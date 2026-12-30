import { ASYNC_SUBTASK_RECIPE_TAG } from "../runtime/collaboration-baseline.ts";
import { isIdentifiedHumanOwner } from "../runtime/detached-runs.ts";
import type { SpaceActivityEntry, SpaceActivityOutcome } from "./space-activity-access.ts";
import {
  actorFromNormalizedId,
  normalizeCanonicalActorString,
  resolveVerifiedEventActor,
} from "./space-activity-projectors.ts";
import {
  UNKNOWN_ACTOR,
  actorOf,
  deriveMemoryActorKind,
  makeEntry,
  mapRing0StateToOutcome,
  num,
  str,
  withRecordedReason,
  type ProjectionContext,
} from "./space-activity-queries.ts";

export function projectDecisionCommitmentMargin(ctx: ProjectionContext): SpaceActivityEntry | null {
  const { event, lookups, sanitizer, includeArchived, labelMax, maxAnns } = ctx;
  const id = event.entityId;
  if (!id) return null;

  if (event.type === "mandate.created" || event.type === "mandate.flipped") {
    const m = lookups.getMandate(id);
    if (!m) return null;
    let anns = lookups.findLinkedAnnotations([`mandate:${id}`, id], { maxItems: maxAnns });
    if (ctx.includeAnnotations && event.type === "mandate.flipped" && m.flippedReason) {
      anns = withRecordedReason(anns, {
        id: `mandate_flip:${id}`, text: sanitizer.redactText(m.flippedReason, labelMax),
        actorKind: "human", actorId: null, updatedAtMs: m.flippedAtMs ?? m.updatedAtMs, maxItems: maxAnns,
      });
    }
    return makeEntry(ctx, {
      category: "decision", outcome: event.type === "mandate.flipped" ? "revoked" : "committed",
      actor: resolveVerifiedEventActor(event.payload) ?? actorOf("human", "route_inferred"),
      target: {
        kind: "mandate", id, label: sanitizer.redactText(m.title, labelMax),
        observedVersion: `epoch:${event.authorityEpoch}`, currentVersion: `epoch:${m.authorityEpoch}:${m.status}`,
        currentState: m.status, superseded: event.type === "mandate.created" && m.status !== "active",
      },
      verifiedStores: ["daemon_events", "mandate_store"], linkedAnnotations: anns,
    });
  }

  if (event.type === "deliberation.created" || event.type === "deliberation.flipped") {
    const d = lookups.getDeliberation(id);
    if (!d) return null;
    let anns = lookups.findLinkedAnnotations([`deliberation:${id}`, id], { maxItems: maxAnns });
    if (ctx.includeAnnotations && event.type === "deliberation.flipped") {
      const trig = d.flipConditions.find((fc) => fc.triggered && fc.triggerEvidence);
      if (trig?.triggerEvidence) {
        anns = withRecordedReason(anns, {
          id: `delib_flip:${id}:${trig.id}`, text: sanitizer.redactText(trig.triggerEvidence, labelMax),
          actorKind: "human", actorId: null, updatedAtMs: trig.triggeredAtMs ?? d.updatedAtMs, maxItems: maxAnns,
        });
      }
    }
    return makeEntry(ctx, {
      category: "decision", outcome: event.type === "deliberation.flipped" ? "revoked" : "committed",
      actor: resolveVerifiedEventActor(event.payload) ?? actorOf("human", "route_inferred"),
      target: {
        kind: "deliberation", id, label: sanitizer.redactText(d.question, labelMax),
        observedVersion: `epoch:${event.authorityEpoch}`, currentVersion: `epoch:${d.authorityEpoch}:${d.status}`,
        currentState: d.status, superseded: event.type === "deliberation.created" && d.status !== "active",
      },
      verifiedStores: ["daemon_events", "deliberation_store"], linkedAnnotations: anns,
    });
  }

  if (event.type === "commitment.created" || event.type === "commitment.updated") {
    const cm = lookups.getCommitment(id);
    if (!cm) return null;
    const obsRev = num(event.payload, "revision");
    const keys = [`commitment:${id}`, id];
    const safeRef = sanitizer.sanitizeSourceRef(cm.sourceRef);
    if (safeRef) keys.push(safeRef);
    return makeEntry(ctx, {
      category: "commitment", outcome: cm.status === "cancelled" ? "cancelled" : "committed",
      actor: resolveVerifiedEventActor(event.payload) ?? UNKNOWN_ACTOR,
      target: {
        kind: "commitment", id, label: sanitizer.redactText(cm.title, labelMax),
        observedVersion: obsRev !== null ? `rev:${obsRev}` : str(event.payload, "status"),
        currentVersion: `rev:${cm.revision}:${cm.status}`, currentState: cm.status,
        superseded: obsRev !== null ? cm.revision > obsRev : event.type === "commitment.created" && cm.revision > 1,
      },
      verifiedStores: ["daemon_events", "commitment_store"],
      linkedAnnotations: lookups.findLinkedAnnotations(keys, { maxItems: maxAnns, excludeIds: new Set([id]) }),
    });
  }

  const mn = lookups.getVisibleMarginNote(id);
  if (!mn || (mn.status === "archived" && !includeArchived)) return null;
  if (lookups.getSameCompartmentNote(mn.noteId).state !== "visible") return null;
  const nextStatus = str(event.payload, "status") ?? mn.status;
  // Route allows space-scoped non-human callers for accept/dismiss/ignore; use verified actorId when recorded, else unknown.
  const actor =
    event.type === "margin_note.created"
      ? actorOf("assistant", "verified", "silan:margin_notes")
      : (resolveVerifiedEventActor(event.payload) ?? UNKNOWN_ACTOR);
  return makeEntry(ctx, {
    category: "annotation",
    outcome: event.type === "margin_note.created" ? "proposed" : nextStatus === "archived" ? "archived" : nextStatus === "dismissed" ? "rejected" : "committed",
    actor,
    target: {
      kind: "margin_note", id, label: sanitizer.redactText(mn.title, labelMax),
      observedVersion: event.type === "margin_note.created" ? "open" : nextStatus,
      currentVersion: mn.status, currentState: mn.status,
      superseded: event.type === "margin_note.created" && mn.status !== "open",
      openEndpoint: sanitizer.safeSpaceEndpoint(`/margin-notes?noteId=${encodeURIComponent(mn.noteId)}`),
    },
    verifiedStores: ["daemon_events", "margin_note_store"],
    linkedAnnotations: lookups.findLinkedAnnotations([`note:${mn.noteId}`, mn.noteId], { maxItems: maxAnns, excludeIds: new Set([id]) }),
  });
}

export function projectMemoryAndCognition(ctx: ProjectionContext): SpaceActivityEntry | null {
  const { deps, access, event, lookups, sanitizer, labelMax, maxAnns } = ctx;
  const space = access.liveSpace;
  if (
    event.type === "memory.upserted" ||
    event.type === "memory.archived" ||
    event.type === "memory.woken" ||
    event.type === "provenance.linked" ||
    event.type === "preference.recorded"
  ) {
    const id = event.entityId;
    const entry = id ? lookups.getVisibleMemory(id) : null;
    if (!id || !entry) return null;
    const obsRev = num(event.payload, "revision");
    const kind = deriveMemoryActorKind(entry);
    const keys = [`memory:${id}`, id];
    const safeRef = sanitizer.sanitizeSourceRef(entry.sourceRef);
    if (safeRef) keys.push(safeRef);
    return makeEntry(ctx, {
      category: "memory",
      outcome: event.type === "memory.archived" ? "archived" : event.type === "provenance.linked" ? "recorded" : "committed",
      actor: actorOf(kind, kind === "unknown" ? "unknown" : "verified", entry.botId ? `bot:${entry.botId}` : null, { botId: entry.botId ?? null }),
      target: {
        kind: "memory", id, label: sanitizer.redactText(entry.title, labelMax),
        observedVersion: obsRev !== null ? `rev:${obsRev}` : null,
        currentVersion: `rev:${entry.revision}`, currentState: entry.lifecycleState,
        superseded: obsRev !== null && entry.revision > obsRev,
      },
      verifiedStores: ["daemon_events", "memory_store"],
      linkedAnnotations: lookups.findLinkedAnnotations(keys, { maxItems: maxAnns, excludeIds: new Set([id]) }),
    });
  }

  if (event.type === "synthesis.created" || event.type === "synthesis.revised") {
    const latest = deps.synthesisStore?.getLatest(space.id) ?? null;
    if (!latest) return null;
    const obsRev = num(event.payload, "revision");
    return makeEntry(ctx, {
      category: "memory", outcome: "committed", actor: UNKNOWN_ACTOR,
      target: {
        kind: "synthesis", id: event.entityId ?? latest.id, label: "Living Synthesis",
        observedVersion: obsRev !== null ? `rev:${obsRev}` : null, currentVersion: `rev:${latest.revision}`,
        currentState: "active", superseded: obsRev !== null && latest.revision > obsRev,
        openEndpoint: sanitizer.safeSpaceEndpoint("/synthesis"),
      },
      verifiedStores: ["daemon_events", "synthesis_store"],
    });
  }

  const cmp = str(event.payload, "compartmentId");
  if (cmp && cmp !== space.compartmentId) return null;
  let actor: SpaceActivityEntry["actor"] = resolveVerifiedEventActor(event.payload) ?? UNKNOWN_ACTOR;
  const stores = ["daemon_events"];
  if (actor.kind === "unknown") {
    if (event.type === "memory.consolidated") {
      actor = actorOf("system", "verified", "silan:consolidation");
    } else if (event.type === "memory.deleted") {
      actor = actorOf("human", "route_inferred");
    } else if (event.type === "memory.suppressed" && event.entityId) {
      const creator = lookups.getMemorySuppressionCreator(event.entityId);
      if (creator) {
        actor = actorFromNormalizedId(creator);
        stores.push("memory_suppressions");
      }
    }
  } else if (event.type === "memory.suppressed" && event.entityId) {
    stores.push("memory_suppressions");
  }
  const payloadMemoryId = str(event.payload, "memoryId");
  const payloadLineageId = str(event.payload, "lineageId");
  const resolvedMemId = payloadMemoryId ?? event.entityId ?? `mem_${event.cursor}`;
  return makeEntry(ctx, {
    category: "memory",
    outcome: event.type === "memory.deleted" ? "deleted" : event.type === "memory.consolidation_undone" ? "undone" : "committed",
    actor,
    target: {
      kind: "memory",
      id: resolvedMemId,
      label: null,
      ...(payloadLineageId && payloadLineageId !== resolvedMemId ? { observedVersion: payloadLineageId } : {}),
      currentState: event.type === "memory.deleted" ? "deleted" : event.type === "memory.suppressed" ? "suppressed" : null,
    },
    verifiedStores: stores,
  });
}

export function projectRemainingDomainEvents(ctx: ProjectionContext): SpaceActivityEntry | null {
  const { deps, access, event, lookups, sanitizer, labelMax } = ctx;
  const space = access.liveSpace;

  if (event.type.startsWith("plan.")) {
    const runId = str(event.payload, "runId") ?? event.entityId;
    const bundle = runId ? (deps.planStore?.getPlanRunBundle(runId) ?? null) : null;
    if (!bundle || bundle.run.spaceId !== space.id) return null;
    return makeEntry(ctx, {
      category: "plan_playbook",
      outcome: event.type === "plan.paused_epoch_flip" ? "stale_or_revoked" : event.type === "plan.deliberation_flip_candidate" ? "proposed" : "committed",
      actor: event.type === "plan.paused_epoch_flip" ? actorOf("system", "verified", "daemon:authority_guard") : UNKNOWN_ACTOR,
      target: { kind: "plan", id: bundle.run.id, label: sanitizer.redactText(bundle.run.goal, labelMax), observedVersion: str(event.payload, "runStatus"), currentVersion: bundle.run.status, currentState: bundle.run.status },
      runRef: { runId: bundle.run.id },
      verifiedStores: ["daemon_events", "plan_store"],
    });
  }

  if (event.type.startsWith("playbook.")) {
    const pb = event.entityId ? (deps.playbookStore?.getPlaybook(event.entityId) ?? null) : null;
    if (pb && pb.spaceId !== space.id) return null;
    return makeEntry(ctx, {
      category: "plan_playbook",
      outcome: event.type === "playbook.proposal_created" ? "proposed" : "committed",
      actor: UNKNOWN_ACTOR,
      target: { kind: "playbook", id: event.entityId ?? `pb_${event.cursor}`, label: pb ? sanitizer.redactText(pb.name, labelMax) : null, observedVersion: pb ? `v${pb.version}` : null, currentVersion: pb ? `v${pb.version}` : null, currentState: pb?.status ?? null },
      verifiedStores: pb ? ["daemon_events", "playbook_store"] : ["daemon_events"],
    });
  }

  if (event.type.startsWith("collaboration.")) {
    const runId = event.entityId ?? str(event.payload, "runId");
    const collab = runId ? deps.store.collaborations.getRun(runId) : null;
    if (!collab || collab.run.spaceId !== space.id) return null;
    if (lookups.isCompartmentShredded(collab.run.compartmentId)) return null;
    if (
      collab.participants.some(
        (p) => lookups.isCompartmentShredded(p.botCompartmentId) || (p.botId && lookups.excludedBotIds.has(p.botId)),
      )
    ) {
      return null;
    }
    if (collab.run.recipeTag === ASYNC_SUBTASK_RECIPE_TAG) {
      const normViewer = normalizeCanonicalActorString(access.viewer.actorId).actorId ?? access.viewer.actorId;
      const normInit = normalizeCanonicalActorString(collab.run.initiatorActor).actorId ?? collab.run.initiatorActor;
      if (
        !access.isHumanViewer ||
        access.effectiveBot !== null ||
        space.spaceKind !== "personal" ||
        deps.enableDetachedRuns !== true ||
        !isIdentifiedHumanOwner(normViewer) ||
        normInit !== normViewer
      ) {
        return null;
      }
    } else if (access.effectiveBot && !collab.participants.some((p) => p.botId === access.effectiveBot!.id)) {
      return null;
    }
    const outcome: SpaceActivityOutcome =
      event.type === "collaboration.revoked" ? "revoked"
        : event.type === "collaboration.cancelled" ? "cancelled"
          : event.type === "collaboration.stalled" || event.type === "collaboration.paused_recoverable" ? "interrupted"
            : event.type === "collaboration.completed" ? "committed" : "in_progress";
    const actor =
      event.type === "collaboration.created"
        ? (resolveVerifiedEventActor(event.payload) ?? actorFromNormalizedId(collab.run.initiatorActor))
        : event.type === "collaboration.cancelled"
          ? (resolveVerifiedEventActor(event.payload, ["cancelledBy"]) ?? UNKNOWN_ACTOR)
          : event.type === "collaboration.revoked"
            ? (resolveVerifiedEventActor(event.payload) ?? actorOf("system", "verified", "daemon:authority_guard"))
            : (resolveVerifiedEventActor(event.payload) ?? UNKNOWN_ACTOR);
    return makeEntry(ctx, {
      category: "collaboration", outcome, actor,
      target: {
        kind: "collaboration", id: collab.run.id, label: sanitizer.redactText(collab.run.goal, labelMax),
        observedVersion: `rounds:${collab.rounds.length}`, currentVersion: collab.run.status, currentState: collab.run.status,
        superseded: event.type !== "collaboration.completed" && collab.run.status === "converged",
      },
      runRef: { runId: collab.run.id },
      verifiedStores: ["daemon_events", "collaboration_store"],
    });
  }

  if (event.type.startsWith("connector.")) {
    const effId = str(event.payload, "effectId");
    const kEff = effId ? deps.kernel.getEffect(effId) : null;
    const st = typeof kEff?.state === "string" ? kEff.state : null;
    return makeEntry(ctx, {
      category: "connector",
      outcome: event.type === "connector.draft_staged" ? "pending_approval" : event.type === "connector.dispatched" ? mapRing0StateToOutcome(st) : "committed",
      actor: event.type === "connector.synced" ? actorOf("system", "verified", "daemon:connector") : UNKNOWN_ACTOR,
      target: { kind: "connector", id: event.entityId ?? `conn_${event.cursor}`, label: str(event.payload, "kind"), currentVersion: st, currentState: st },
      runRef: { effectId: effId },
      verifiedStores: kEff ? ["daemon_events", "ring0_effects"] : ["daemon_events"],
    });
  }

  if (event.type === "node.lease_dispatched" || event.type === "node.lease_revoked") {
    const leaseId = event.entityId;
    if (!leaseId) return null;
    const lease = deps.store.nodes.getLease(leaseId) ?? null;
    if (lease && lease.spaceId !== space.id) return null;
    const nodeId = lease?.nodeId ?? str(event.payload, "nodeId");
    const outcome: SpaceActivityOutcome =
      event.type === "node.lease_revoked" || lease?.status === "fenced_revoked" ? "revoked"
        : lease?.status === "completed" ? "committed"
          : lease?.status === "failed" || lease?.status === "expired" ? "failed" : "in_progress";
    const reason = str(event.payload, "reason");
    const persistedLeaseActor = resolveVerifiedEventActor(event.payload);
    const leaseActor =
      persistedLeaseActor ??
      (event.type === "node.lease_dispatched"
        ? nodeId
          ? actorOf("system", "verified", `node:${nodeId}`)
          : UNKNOWN_ACTOR
        : reason === "NodeRevoked"
          ? actorOf("human", "route_inferred")
          : reason !== null || lease?.status === "fenced_revoked"
            ? actorOf("system", "verified", "daemon:node_hub")
            : UNKNOWN_ACTOR);
    return makeEntry(ctx, {
      category: "compute_node", outcome,
      actor: leaseActor,
      target: {
        kind: "node_lease", id: leaseId, label: nodeId ? `node:${nodeId}` : null,
        observedVersion: lease ? `fence:${lease.fencingToken}` : null,
        currentVersion: lease?.status ?? null, currentState: lease?.status ?? null,
        superseded: event.type === "node.lease_dispatched" && lease !== null && lease.status !== "leased" && lease.status !== "running",
      },
      verifiedStores: lease ? ["daemon_events", "node_store"] : ["daemon_events"],
    });
  }

  if (event.type === "runtime.turn") {
    const turnId = event.entityId;
    const liveTurn = turnId ? deps.store.getChatTurnById(space.id, turnId) : null;
    if (!turnId || !liveTurn) return null;
    const turnBotId = liveTurn.speaker?.botId ?? null;
    if ((turnBotId && lookups.excludedBotIds.has(turnBotId)) || (access.effectiveBot && turnBotId && turnBotId !== access.effectiveBot.id)) {
      return null;
    }
    return makeEntry(ctx, {
      category: "run", outcome: "recorded",
      actor: actorOf("assistant", "verified", turnBotId ? `bot:${turnBotId}` : "silan:brain", { botId: turnBotId }),
      target: { kind: "turn", id: turnId, label: liveTurn.mode ? `turn:${liveTurn.mode}` : "turn", observedVersion: liveTurn.turnWeight, currentVersion: liveTurn.turnWeight, currentState: "recorded" },
      verifiedStores: ["daemon_events", "chat_turns_metadata"],
    });
  }

  if (event.type === "clip.created") {
    return makeEntry(ctx, {
      category: "space", outcome: "committed",
      actor: resolveVerifiedEventActor(event.payload) ?? actorOf("human", "route_inferred"),
      target: { kind: "clip", id: event.entityId ?? `clip_${event.cursor}`, label: str(event.payload, "title") ? sanitizer.redactText(str(event.payload, "title")!, labelMax) : null },
      verifiedStores: ["daemon_events"],
    });
  }

  if (event.type === "workstream.bound" || event.type === "workstream.archived" || event.type === "workstream.acked" || event.type === "contract.changed") {
    return makeEntry(ctx, {
      category: "space",
      outcome: event.type === "workstream.archived" ? "archived" : "committed",
      actor: event.type === "contract.changed" ? actorOf("system", "verified", "daemon:contract_drift") : (resolveVerifiedEventActor(event.payload) ?? UNKNOWN_ACTOR),
      target: { kind: event.type === "contract.changed" ? "contract" : "workstream", id: event.entityId ?? `ws_${event.cursor}`, label: sanitizer.toSafePathLabel(str(event.payload, "relPath")) },
      verifiedStores: ["daemon_events"],
    });
  }

  if (event.type.startsWith("space.") || event.type.startsWith("shared_space.")) {
    const isSovereignLocalRoute = event.type.startsWith("space.") || event.type === "shared_space.created";
    return makeEntry(ctx, {
      category: "space",
      outcome: event.type === "space.archived" ? "archived" : event.type === "shared_space.tombstoned" ? "revoked" : "committed",
      actor: resolveVerifiedEventActor(event.payload) ?? (isSovereignLocalRoute ? actorOf("human", "route_inferred") : UNKNOWN_ACTOR),
      target: {
        kind: "space", id: space.id, label: sanitizer.redactText(space.name, labelMax),
        observedVersion: str(event.payload, "status"), currentVersion: `${space.lifecycleState}:${space.status}`,
        currentState: space.lifecycleState, superseded: event.type === "space.archived" && space.lifecycleState === "active",
      },
      verifiedStores: ["daemon_events", "space_store"],
    });
  }

  return null;
}
