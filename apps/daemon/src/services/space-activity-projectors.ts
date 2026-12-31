import {
  type BatchCoEditManifest,
  type DaemonEvent,
  type DaemonEventType,
  type S2SuspendedFiberState,
} from "../../../../packages/contracts/src/index.ts";
import { isIdentifiedHumanOwner } from "../runtime/detached-runs.ts";
import { buildDetachedRunStatus } from "../s2/run-status.ts";
import {
  type SpaceActivityActorKind,
  type SpaceActivityDeps,
  type SpaceActivityEntry,
  type SpaceActivityOutcome,
  type SpaceActivitySanitizer,
  type VerifiedSpaceActivityAccess,
} from "./space-activity-access.ts";
import {
  EXTERNAL_FS_SYNC_EVENT_SOURCE,
  loadMountedFsHashByDisplayPath,
} from "./space-activity-fs-sync.ts";
import {
  UNKNOWN_ACTOR,
  actorOf,
  deriveCanvasLatestActor,
  makeEntry,
  mapRing0StateToOutcome,
  num,
  str,
  withRecordedReason,
  type ProjectionContext,
  type SpaceActivityLookups,
} from "./space-activity-queries.ts";
import {
  projectDecisionCommitmentMargin,
  projectMemoryAndCognition,
  projectRemainingDomainEvents,
} from "./space-activity-cognition-projectors.ts";

export { mapRing0StateToOutcome, type ProjectionContext };

/** Strictly excluded private, credential, isolated, keyboard telemetry, micro-turn spam, and host-global events. */
export const HARD_EXCLUDED_EVENT_TYPES: ReadonlySet<DaemonEventType> = new Set([
  "daemon.started", "system.locked", "secret.stored", "secret.rotated", "secret.revoked",
  "secret.scan_blocked", "secret.accident_scrubbed", "spend.recorded",
  "ime.paired", "ime.device_revoked", "ime.event_ingested",
  "backup.exported", "backup.restored", "backup.open_exported",
  "bot.created", "bot.updated", "bot.archived", "bot.woken",
  "isolated_run.created", "isolated_run.executed", "isolated_run.revealed", "isolated_run.shredded",
  "settings.model_updated", "conversation.deleted", "outbox.item_enqueued", "outbox.batch_delivered",
  "mcp_memory.client_created", "mcp_memory.client_revoked", "node.paired", "node.revoked", "compartment.shredded",
  "runtime.turn", "runtime.reflected", "tension.extracted", "collaboration.step_progress",
]);

const bool = (p: Record<string, unknown>, k: string): boolean | null =>
  typeof p[k] === "boolean" ? (p[k] as boolean) : null;

/**
 * Normalizes any persisted or auth-derived actor identifier so repeated prefixes
 * (`human:human:...`, `agent:bot:...`, `agent:silan:...`, `agent:agent:...`) never survive.
 */
export function normalizeCanonicalActorString(
  raw: string | null | undefined,
): { readonly kind: SpaceActivityActorKind; readonly actorId: string | null; readonly botId: string | null } {
  if (!raw || typeof raw !== "string") return { kind: "unknown", actorId: null, botId: null };
  const trimmed = raw.trim();
  if (!trimmed) return { kind: "unknown", actorId: null, botId: null };

  if (trimmed.startsWith("human:")) {
    const clean = trimmed.replace(/^(?:human:)+/, "").trim();
    if (!clean) return { kind: "unknown", actorId: null, botId: null };
    const safeClean =
      clean.startsWith("bot:") || clean.startsWith("silan:")
        ? clean.replace(/^(?:bot:|silan:)+/, "").trim()
        : clean;
    return safeClean
      ? { kind: "human", actorId: `human:${safeClean}`, botId: null }
      : { kind: "unknown", actorId: null, botId: null };
  }

  const strippedAgent = trimmed.replace(/^(?:agent:)+/, "").trim();
  if (strippedAgent.startsWith("bot:")) {
    const botId = strippedAgent.replace(/^(?:bot:)+/, "").trim();
    return botId
      ? { kind: "assistant", actorId: `bot:${botId}`, botId }
      : { kind: "unknown", actorId: null, botId: null };
  }
  if (strippedAgent.startsWith("silan:")) {
    const tail = strippedAgent.replace(/^(?:silan:)+/, "").trim() || "brain";
    return { kind: "assistant", actorId: `silan:${tail}`, botId: null };
  }
  if (strippedAgent.startsWith("persona:") || strippedAgent.toLowerCase().startsWith("persona:")) {
    const tail = strippedAgent.replace(/^(?:persona:)+/i, "").trim();
    return { kind: "assistant", actorId: tail ? `persona:${tail}` : "agent:persona", botId: null };
  }
  if (trimmed.startsWith("agent:")) {
    const safeAgent = strippedAgent.replace(/^(?:human:)+/, "").trim();
    return safeAgent
      ? { kind: "assistant", actorId: `agent:${safeAgent}`, botId: null }
      : { kind: "unknown", actorId: null, botId: null };
  }
  if (trimmed.startsWith("daemon:") || trimmed.startsWith("system:") || trimmed.startsWith("node:")) {
    return { kind: "system", actorId: trimmed, botId: null };
  }
  return { kind: "unknown", actorId: null, botId: null };
}

export function actorFromNormalizedId(rawActorId: string | null | undefined): SpaceActivityEntry["actor"] {
  const norm = normalizeCanonicalActorString(rawActorId);
  if (norm.kind === "unknown") return UNKNOWN_ACTOR;
  return actorOf(norm.kind, "verified", norm.actorId, { botId: norm.botId });
}

export function resolveVerifiedEventActor(
  payload: Record<string, unknown>,
  extraActorKeys?: readonly string[],
): SpaceActivityEntry["actor"] | null {
  const explicitKind = str(payload, "actorKind");
  if (explicitKind === "unknown") return UNKNOWN_ACTOR;

  let rawAid = str(payload, "actorId");
  if (!rawAid && extraActorKeys) {
    for (const k of extraActorKeys) {
      const candidate = str(payload, k);
      if (candidate) {
        rawAid = candidate;
        break;
      }
    }
  }
  const rawInit = str(payload, "initiatedByActorId");
  const normInit = rawInit ? normalizeCanonicalActorString(rawInit).actorId : null;
  const rawBotId = str(payload, "botId");
  const explicitCertainty = str(payload, "actorCertainty");
  const author = str(payload, "author");

  if (explicitKind === "human" || explicitKind === "assistant" || explicitKind === "system") {
    const normAid = rawAid ? normalizeCanonicalActorString(rawAid) : null;
    if (explicitKind === "assistant" && normAid?.kind === "human") {
      return actorOf("assistant", "verified", author === "persona" ? "agent:persona" : "silan:brain", {
        botId: rawBotId ?? null,
        initiatedByActorId: normInit ?? normAid.actorId,
      });
    }
    const resolvedActorId = normAid && normAid.kind !== "unknown" ? normAid.actorId : rawAid;
    const resolvedBotId = rawBotId ?? normAid?.botId ?? null;
    const certainty: "verified" | "route_inferred" =
      explicitCertainty === "route_inferred"
        ? "route_inferred"
        : resolvedActorId !== null || explicitCertainty === "verified"
          ? "verified"
          : "route_inferred";
    return actorOf(explicitKind, certainty, resolvedActorId, {
      botId: resolvedBotId,
      initiatedByActorId: normInit,
    });
  }

  if (author === "silan" || author === "persona") {
    const normAid = rawAid ? normalizeCanonicalActorString(rawAid) : null;
    const humanInit = normInit ?? (normAid?.kind === "human" ? normAid.actorId : null);
    const resolvedActorId =
      normAid?.kind === "human"
        ? author === "silan"
          ? "silan:brain"
          : null
        : (normAid?.actorId ?? (author === "silan" ? "silan:brain" : null));
    return actorOf("assistant", "verified", resolvedActorId, {
      botId: rawBotId ?? normAid?.botId ?? null,
      initiatedByActorId: humanInit,
    });
  }

  if (rawAid) {
    const parsed = actorFromNormalizedId(rawAid);
    if (parsed.kind !== "unknown") {
      return {
        ...parsed,
        botId: rawBotId ?? parsed.botId,
        initiatedByActorId: normInit ?? parsed.initiatedByActorId,
      };
    }
  }
  return null;
}

export function isEventPreExcluded(
  event: DaemonEvent,
  access: VerifiedSpaceActivityAccess,
  lookups: SpaceActivityLookups,
): boolean {
  if (HARD_EXCLUDED_EVENT_TYPES.has(event.type)) return true;
  const payloadBotId = str(event.payload, "botId");
  const payloadBotCmp = str(event.payload, "botCompartmentId");
  if (payloadBotCmp && (lookups.excludedCompartmentIds.has(payloadBotCmp) || lookups.isCompartmentShredded(payloadBotCmp))) {
    return true;
  }
  if (payloadBotId && lookups.excludedBotIds.has(payloadBotId)) return true;
  if (access.effectiveBot && payloadBotId && payloadBotId !== access.effectiveBot.id) return true;
  return false;
}

export function mapBatchStatusToOutcome(manifest: BatchCoEditManifest, hasUnknownKernel: boolean): SpaceActivityOutcome {
  if (hasUnknownKernel || manifest.ambiguousEffectIds.length > 0) return "outcome_unknown";
  switch (manifest.status) {
    case "committed": return "committed";
    case "staged":
    case "committing": return "pending_approval";
    case "rolling_back":
    case "rolled_back": return "rolled_back";
    case "compensation_incomplete": return "partial_or_incomplete";
    case "undone": return "undone";
    case "undo_partial_conflict": return "undone_with_conflict";
    case "rejected": return "rejected";
    default: return "outcome_unknown";
  }
}

export function mapDetachedRunStatusToOutcome(runStatus: string): SpaceActivityOutcome {
  switch (runStatus) {
    case "running": return "in_progress";
    case "suspended": return "pending_approval";
    case "completed": return "committed";
    case "stopped": return "stopped";
    case "revoked": return "revoked";
    case "interrupted": return "interrupted";
    case "failed_clean": return "failed";
    default: return "outcome_unknown";
  }
}

export function probeFiberPendingState(
  fiber: S2SuspendedFiberState,
  lookups: SpaceActivityLookups,
): { livePending: boolean; stale: boolean } {
  if (fiber.status !== "suspended") return { livePending: false, stale: fiber.status === "stale" };
  if (fiber.authorityEpoch !== lookups.currentAuthorityEpoch) return { livePending: false, stale: true };
  if (fiber.mandateFingerprint !== lookups.currentMandateFingerprint) return { livePending: false, stale: true };
  if (fiber.grantId) {
    const grant = lookups.getWorkspaceGrant(fiber.grantId);
    if (grant && grant.status !== "active") return { livePending: false, stale: true };
  }
  return { livePending: true, stale: false };
}

function projectNoteEvent(ctx: ProjectionContext): SpaceActivityEntry | null {
  const { event, lookups, sanitizer, includeArchived, labelMax, maxAnns } = ctx;
  const noteId = event.entityId;
  if (!noteId) return null;
  const checked = lookups.getSameCompartmentNote(noteId);
  if (checked.state === "cross_compartment") return null;
  if (checked.state === "archived" && !includeArchived) return null;
  const liveNote = checked.state === "visible" ? checked.note : null;

  const observedRev = num(event.payload, "revision");
  let actor: SpaceActivityEntry["actor"] = resolveVerifiedEventActor(event.payload) ?? UNKNOWN_ACTOR;
  let batchId: string | null = null;
  if (actor.kind === "unknown" && liveNote && observedRev !== null) {
    const revBlocks = liveNote.blocks.filter((b) => b.attribution.revision === observedRev);
    const seen = new Map<string, SpaceActivityEntry["actor"]>();
    for (const b of revBlocks) {
      const norm = normalizeCanonicalActorString(b.attribution.actorId);
      let resolved: SpaceActivityEntry["actor"];
      if (b.author === "user") {
        resolved = actorOf("human", "verified", norm.kind === "human" ? norm.actorId : normalizeCanonicalActorString(`human:${b.attribution.actorId}`).actorId);
      } else if (b.author === "silan" || b.author === "persona") {
        const humanInit = norm.kind === "human" ? norm.actorId : null;
        resolved = actorOf(
          "assistant",
          "verified",
          humanInit ? (b.author === "silan" ? "silan:brain" : null) : norm.actorId,
          {
            botId: norm.botId,
            initiatedByActorId: humanInit,
          },
        );
      } else {
        resolved = UNKNOWN_ACTOR;
      }
      seen.set(`${resolved.kind}\0${resolved.actorId ?? ""}\0${resolved.initiatedByActorId ?? ""}`, resolved);
    }
    if (seen.size === 1) {
      actor = [...seen.values()][0]!;
    } else {
      const batch = lookups.findBatchForNoteRevision(noteId, observedRev);
      if (batch) {
        batchId = batch.batchId;
        const scopeNorm = normalizeCanonicalActorString(batch.botId ? `bot:${batch.botId}` : batch.actorScope);
        const initNorm = batch.actorId !== batch.actorScope ? normalizeCanonicalActorString(batch.actorId).actorId : null;
        actor = actorOf("assistant", "verified", scopeNorm.actorId ?? batch.actorScope, {
          botId: batch.botId ?? scopeNorm.botId,
          initiatedByActorId: initNorm,
        });
      }
    }
  }
  if (actor.kind === "unknown") {
    if (str(event.payload, "source") === "periodic_review") actor = actorOf("assistant", "verified", "silan:periodic_review");
    else if (event.type === "note.deleted") actor = actorOf("human", "route_inferred");
  }

  return makeEntry(ctx, {
    category: "note",
    outcome: event.type === "note.deleted" ? "deleted" : "committed",
    actor,
    target: {
      kind: "note", id: noteId, label: liveNote ? sanitizer.redactText(liveNote.title, labelMax) : null,
      observedVersion: observedRev !== null ? `rev:${observedRev}` : null,
      currentVersion: liveNote ? `rev:${liveNote.revision}` : null,
      currentState: liveNote ? (liveNote.wikiStatus ?? "active") : "deleted",
      superseded: liveNote !== null && observedRev !== null ? liveNote.revision > observedRev : event.type !== "note.deleted" && liveNote === null,
      openEndpoint: liveNote ? sanitizer.safeSpaceEndpoint(`/notes/${encodeURIComponent(noteId)}`) : null,
    },
    runRef: { batchId },
    verifiedStores: liveNote ? ["daemon_events", "note_store"] : ["daemon_events"],
    linkedAnnotations: liveNote ? lookups.findLinkedAnnotations([`note:${noteId}`, noteId], { maxItems: maxAnns }) : [],
  });
}

function projectCanvasEvent(ctx: ProjectionContext): SpaceActivityEntry | null {
  const { event, lookups, sanitizer, labelMax, maxAnns } = ctx;
  const canvasId = str(event.payload, "canvasId") ?? event.entityId;
  if (!canvasId) return null;
  const checked = lookups.getSameCompartmentCanvas(canvasId);
  if (checked.state === "cross_compartment") return null;
  const liveCanvas = checked.state === "visible" ? checked.canvas : null;

  const observedRev = num(event.payload, "revision");
  let actor = resolveVerifiedEventActor(event.payload) ?? UNKNOWN_ACTOR;
  if (actor.kind === "unknown" && liveCanvas && observedRev !== null && liveCanvas.revision === observedRev) {
    const derived = deriveCanvasLatestActor(liveCanvas);
    if (derived.kind !== "unknown") {
      const norm = normalizeCanonicalActorString(derived.actorId);
      actor = actorOf(derived.kind, "verified", norm.actorId ?? derived.actorId, { botId: norm.botId });
    }
  }
  if (actor.kind === "unknown" && (event.type === "canvas.deleted" || event.type === "surface.rules_resolved")) {
    actor = actorOf("human", "route_inferred");
  }

  const refKeys: string[] = [`canvas:${canvasId}`, canvasId];
  if (liveCanvas) {
    for (const node of liveCanvas.nodes) {
      if (node.silan?.refNoteId && lookups.getSameCompartmentNote(node.silan.refNoteId).state === "visible") {
        refKeys.push(`note:${node.silan.refNoteId}`, node.silan.refNoteId);
      }
      if (node.type === "file" && typeof node.file === "string") {
        const sf = sanitizer.toSafePathLabel(node.file);
        if (sf) refKeys.push(`file:${sf}`, sf);
      }
      if (node.silan?.sourceRef) {
        const sr = sanitizer.sanitizeSourceRef(node.silan.sourceRef);
        if (sr) refKeys.push(sr);
      }
    }
  }

  const outcome: SpaceActivityOutcome =
    event.type === "canvas.deleted" ? "deleted"
      : event.type === "surface.rules_resolved" && str(event.payload, "decision") === "reject" ? "rejected"
        : "committed";
  const recordLabel = event.type === "surface.record_saved" ? str(event.payload, "label") : null;
  const rawLabel = liveCanvas ? liveCanvas.title : (str(event.payload, "title") ?? recordLabel);
  const label = rawLabel
    ? sanitizer.redactText(recordLabel && liveCanvas ? `${liveCanvas.title} · ${recordLabel}` : rawLabel, labelMax)
    : null;
  const ruleVer = num(event.payload, "ruleVersion");

  return makeEntry(ctx, {
    category: "canvas", outcome, actor,
    target: {
      kind: event.type.startsWith("surface.") ? "surface" : "canvas",
      id: canvasId, label,
      observedVersion: observedRev !== null ? `rev:${observedRev}` : ruleVer !== null ? `rule_v${ruleVer}` : str(event.payload, "recordId"),
      currentVersion: liveCanvas ? `rev:${liveCanvas.revision}` : null,
      currentState: liveCanvas ? "active" : "deleted",
      superseded: liveCanvas !== null && observedRev !== null ? liveCanvas.revision > observedRev : event.type !== "canvas.deleted" && liveCanvas === null,
      openEndpoint: liveCanvas ? sanitizer.safeSpaceEndpoint(`/canvases/${encodeURIComponent(canvasId)}`) : null,
    },
    verifiedStores: liveCanvas ? ["daemon_events", "note_store"] : ["daemon_events"],
    linkedAnnotations: liveCanvas
      ? lookups.findLinkedAnnotations(refKeys, {
          maxItems: maxAnns,
          excludeIds: new Set([canvasId, ...liveCanvas.nodes.map((n) => n.id)]),
        })
      : [],
  });
}

function projectBatchEvent(ctx: ProjectionContext): SpaceActivityEntry | null {
  const { deps, event, lookups, sanitizer, labelMax, maxAnns } = ctx;
  const batchId = str(event.payload, "batchId") ?? event.entityId;
  const manifest = batchId ? lookups.getBatch(batchId) : null;
  if (!batchId || !manifest) return null;

  let hasUnknown = false;
  const refKeys: string[] = [`batch:${batchId}`, batchId];
  for (const f of manifest.files) {
    const st = deps.kernel.getEffect(f.preassignedEffectId)?.state;
    if (st === "Dispatched" || st === "OutcomeUnknown") hasUnknown = true;
    const safePath = sanitizer.toSafePathLabel(f.canonicalPath || f.path);
    if (safePath) refKeys.push(`file:${safePath}`, safePath);
  }
  for (const n of manifest.notes) {
    if (lookups.getSameCompartmentNote(n.noteId).state === "visible") refKeys.push(`note:${n.noteId}`, n.noteId);
  }

  const outcome: SpaceActivityOutcome =
    event.type === "batch_coedit.undone"
      ? manifest.status === "undo_partial_conflict" ? "undone_with_conflict" : "undone"
      : event.type === "batch_coedit.rolled_back"
        ? manifest.status === "compensation_incomplete" ? "partial_or_incomplete" : "rolled_back"
        : mapBatchStatusToOutcome(manifest, hasUnknown);

  return makeEntry(ctx, {
    category: "coedit_batch",
    outcome,
    actor:
      event.type === "batch_coedit.undone"
        ? (resolveVerifiedEventActor(event.payload) ?? actorOf("human", "route_inferred"))
        : actorOf(
            "assistant",
            "verified",
            manifest.botId ? `bot:${manifest.botId}` : (normalizeCanonicalActorString(manifest.actorScope).actorId ?? manifest.actorScope),
            {
              botId: manifest.botId,
              initiatedByActorId:
                manifest.actorId !== manifest.actorScope
                  ? (normalizeCanonicalActorString(manifest.actorId).actorId ?? manifest.actorId)
                  : null,
            },
          ),
    target: {
      kind: "batch", id: batchId, label: sanitizer.redactText(manifest.summary, labelMax),
      observedVersion: manifest.grantVersion ? `grant_v${manifest.grantVersion}` : `epoch:${manifest.authorityEpoch}`,
      currentVersion: `status:${manifest.status}`, currentState: manifest.status,
      superseded: event.type === "batch_coedit.committed" && manifest.status !== "committed",
      openEndpoint: sanitizer.safeSpaceEndpoint(`/s2/batches/${encodeURIComponent(batchId)}`),
    },
    runRef: { runId: manifest.ownership.runId, batchId, fiberId: manifest.fiberId },
    verifiedStores: ["daemon_events", "s2_batch_manifest", "ring0_effects"],
    linkedAnnotations: lookups.findLinkedAnnotations(refKeys, { maxItems: maxAnns }),
  });
}

function projectFiberEvent(ctx: ProjectionContext): SpaceActivityEntry | null {
  const { deps, event, lookups, sanitizer, labelMax, maxAnns } = ctx;
  const fiberId = str(event.payload, "fiberId") ?? event.entityId;
  const fiber = fiberId ? lookups.getFiber(fiberId) : null;
  if (!fiberId || !fiber) return null;

  const linkedBatch = fiber.batchId ? lookups.getBatch(fiber.batchId) : null;
  const probe = probeFiberPendingState(fiber, lookups);
  let outcome: SpaceActivityOutcome;
  let actor: SpaceActivityEntry["actor"];

  if (event.type === "s2.fiber_suspended") {
    outcome = probe.livePending ? "pending_approval" : probe.stale ? "stale_or_revoked" : fiber.status === "rejected" ? "rejected" : "approved_unverified";
    actor = fiber.ownership.ownerBotId
      ? actorOf("assistant", "verified", `bot:${fiber.ownership.ownerBotId}`, { botId: fiber.ownership.ownerBotId })
      : fiber.ownership.runId
        ? actorOf("assistant", "verified", "silan:brain")
        : UNKNOWN_ACTOR;
  } else {
    const approved = bool(event.payload, "approved");
    const contDone = bool(event.payload, "continuationCompleted");
    if (approved === false || fiber.status === "rejected") {
      outcome = "rejected";
    } else if (fiber.kind === "batch_coedit" && linkedBatch) {
      const hasUnknown = linkedBatch.files.some((f) => {
        const st = deps.kernel.getEffect(f.preassignedEffectId)?.state;
        return st === "Dispatched" || st === "OutcomeUnknown";
      });
      outcome = mapBatchStatusToOutcome(linkedBatch, hasUnknown);
    } else if (fiber.kind === "mcp_effect" && fiber.effectId) {
      const st = deps.kernel.getEffect(fiber.effectId)?.state;
      outcome = mapRing0StateToOutcome(typeof st === "string" ? st : null);
    } else if (approved === true) {
      outcome = contDone === true ? "recorded" : "approved_unverified";
    } else {
      outcome = "outcome_unknown";
    }
    const persistedActor = resolveVerifiedEventActor(event.payload);
    const rawOwner = fiber.grantProposal?.ownerActorId ?? fiber.grantRevokeProposal?.ownerActorId ?? null;
    const owner = rawOwner ? (normalizeCanonicalActorString(rawOwner).actorId ?? rawOwner) : null;
    actor = persistedActor ?? actorOf("human", owner ? "verified" : "route_inferred", owner);
  }

  const refKeys = [`fiber:${fiberId}`, fiberId];
  if (fiber.batchId) refKeys.push(`batch:${fiber.batchId}`, fiber.batchId);
  if (fiber.effectId) refKeys.push(`effect:${fiber.effectId}`, fiber.effectId);
  let anns = lookups.findLinkedAnnotations(refKeys, { maxItems: maxAnns });
  if (ctx.includeAnnotations && fiber.staleReason) {
    anns = withRecordedReason(anns, {
      id: `stale:${fiberId}`, text: sanitizer.redactText(fiber.staleReason, labelMax),
      actorKind: "system", actorId: null, updatedAtMs: fiber.updatedAtMs, maxItems: maxAnns,
    });
  }

  return makeEntry(ctx, {
    category: "approval", outcome, actor,
    target: {
      kind: "fiber", id: fiberId, label: sanitizer.redactText(fiber.summary, labelMax),
      observedVersion: `gen:${fiber.generation}`, currentVersion: `status:${probe.stale ? "stale" : fiber.status}`,
      currentState: probe.stale ? "stale" : fiber.status,
      superseded: event.type === "s2.fiber_suspended" && !probe.livePending,
      openEndpoint: sanitizer.safeSpaceEndpoint(`/s2/fibers/${encodeURIComponent(fiberId)}`),
    },
    runRef: { runId: fiber.ownership.runId, batchId: fiber.batchId, fiberId, effectId: fiber.effectId ?? null },
    verifiedStores: linkedBatch ? ["daemon_events", "s2_fiber_state", "s2_batch_manifest"] : ["daemon_events", "s2_fiber_state"],
    linkedAnnotations: anns,
  });
}

function projectEffectEvent(
  ctx: ProjectionContext,
  liveFsHashes?: ReadonlyMap<string, string>,
): SpaceActivityEntry | null {
  const { deps, access, event, lookups, sanitizer, labelMax, maxAnns } = ctx;
  if (
    event.type === "effect.reconciled" &&
    (str(event.payload, "source") === EXTERNAL_FS_SYNC_EVENT_SOURCE || event.payload.externalDiskChange === true)
  ) {
    const rawChangeKind = str(event.payload, "changeKind");
    const changeKind: "created" | "modified" | "deleted" =
      rawChangeKind === "created" || rawChangeKind === "deleted" ? rawChangeKind : "modified";
    const safePath = sanitizer.toSafePathLabel(str(event.payload, "relPath"));
    if (!safePath) return null;
    const prevSha = str(event.payload, "previousSha256");
    const eventSha = str(event.payload, "sha256");
    const hashes = liveFsHashes ?? loadMountedFsHashByDisplayPath(deps, access.liveSpace);
    const liveSha = hashes.get(safePath) ?? null;

    const action =
      changeKind === "created"
        ? "file.external_created"
        : changeKind === "deleted"
          ? "file.external_deleted"
          : "file.external_modified";
    const outcome: SpaceActivityOutcome = changeKind === "deleted" ? "deleted" : "reconciled";
    const observedVersion =
      changeKind === "deleted"
        ? prevSha
          ? `sha256:${prevSha.slice(0, 12)}`
          : "deleted"
        : eventSha
          ? `sha256:${eventSha.slice(0, 12)}`
          : changeKind;
    const currentVersion = liveSha ? `sha256:${liveSha.slice(0, 12)}` : "deleted";
    const currentState = liveSha
      ? `external_${changeKind === "deleted" ? "recreated" : changeKind}`
      : "deleted";
    const superseded =
      changeKind === "deleted"
        ? liveSha !== null
        : liveSha === null || (eventSha !== null && liveSha !== eventSha);

    const baseEntry = makeEntry(ctx, {
      category: "file_effect",
      outcome,
      actor: UNKNOWN_ACTOR,
      target: {
        kind: "file",
        id: safePath,
        label: sanitizer.redactText(`${safePath} (external disk ${changeKind})`, labelMax),
        observedVersion,
        currentVersion,
        currentState,
        superseded,
        openEndpoint: null,
      },
      verifiedStores: ["daemon_events", "mounted_fs_snapshot"],
      linkedAnnotations: lookups.findLinkedAnnotations([`file:${safePath}`, safePath], { maxItems: maxAnns }),
    });
    return { ...baseEntry, action };
  }

  const effectId = event.entityId;
  if (!effectId) return null;
  const kEff = deps.kernel.getEffect(effectId);
  const liveState = typeof kEff?.state === "string" ? kEff.state : null;
  const safeTarget = sanitizer.toSafePathLabel(typeof kEff?.target_path === "string" ? kEff.target_path : null);
  const preHash = typeof kEff?.pre_hash === "string" ? kEff.pre_hash : null;
  const postHash = typeof kEff?.post_hash === "string" ? kEff.post_hash : null;

  let outcome: SpaceActivityOutcome;
  let actor: SpaceActivityEntry["actor"] = resolveVerifiedEventActor(event.payload) ?? UNKNOWN_ACTOR;
  if (event.type === "effect.prepared") outcome = "pending_approval";
  else if (event.type === "effect.authorized") { outcome = "approved_unverified"; if (actor.kind === "unknown") actor = actorOf("human", "route_inferred"); }
  else if (event.type === "effect.cancelled") outcome = "cancelled";
  else if (event.type === "effect.reconciled") { outcome = liveState === "Confirmed" ? "committed" : "reconciled"; if (actor.kind === "unknown") actor = actorOf("system", "verified", "daemon:startup"); }
  else {
    const pStatus = str(event.payload, "status");
    if (pStatus === "Undone") outcome = "undone";
    else if (pStatus === "ConflictPreservedUserEdit") outcome = "undone_with_conflict";
    else outcome = liveState !== null ? mapRing0StateToOutcome(liveState) : str(event.payload, "state") === "Confirmed" ? "committed" : "outcome_unknown";
  }

  const refKeys = [`effect:${effectId}`, effectId];
  if (safeTarget) refKeys.push(`file:${safeTarget}`, safeTarget);
  const origId = str(event.payload, "originalEffectId");
  if (origId) refKeys.push(`effect:${origId}`, origId);

  return makeEntry(ctx, {
    category: "file_effect", outcome, actor,
    target: {
      kind: kEff?.sink_id === "local_fs" ? "file" : "effect", id: effectId, label: safeTarget,
      observedVersion: preHash ? `sha256:${preHash.slice(0, 12)}` : null,
      currentVersion: postHash ? `sha256:${postHash.slice(0, 12)}` : null,
      currentState: liveState ?? str(event.payload, "state"),
      superseded:
        (event.type === "effect.prepared" && liveState !== null && liveState !== "Prepared") ||
        (event.type === "effect.authorized" && liveState !== null && liveState !== "Authorized"),
    },
    runRef: { effectId },
    verifiedStores: kEff ? ["daemon_events", "ring0_effects"] : ["daemon_events"],
    linkedAnnotations: lookups.findLinkedAnnotations(refKeys, { maxItems: maxAnns }),
  });
}

function projectDetachedRunEvent(ctx: ProjectionContext): SpaceActivityEntry | null {
  const { deps, access, event, lookups, sanitizer, labelMax, maxAnns } = ctx;
  const space = access.liveSpace;
  if (!access.isHumanViewer || !deps.enableDetachedRuns || !deps.store.attempts.isDetachedStorageEnabled()) return null;
  const runId = event.entityId ?? str(event.payload, "runId");
  if (!runId) return null;
  const inspected = deps.store.attempts.inspectDetachedRunOwnership(space.id, runId);
  if (!inspected.found) return null;
  const att = inspected.attempt;
  const normOwner = normalizeCanonicalActorString(att.ownerActorId).actorId ?? att.ownerActorId;
  const normViewer = normalizeCanonicalActorString(access.viewer.actorId).actorId ?? access.viewer.actorId;
  if (att.botId !== null || !isIdentifiedHumanOwner(normOwner ?? undefined) || normOwner !== normViewer) return null;
  const view =
    deps.noteStore && deps.redactor
      ? buildDetachedRunStatus(
          {
            dataDir: deps.dataDir, kernel: deps.kernel, store: deps.store, envelopeStore: deps.envelopeStore,
            noteStore: deps.noteStore, getRedactorForSpace: deps.getRedactorForSpace ?? (() => deps.redactor!), redactor: deps.redactor,
          },
          space,
          att,
        )
      : null;
  const liveStatus = view?.runStatus ?? att.status;
  return makeEntry(ctx, {
    category: "run",
    outcome: event.type === "s2.run_started" ? "in_progress" : mapDetachedRunStatusToOutcome(liveStatus),
    actor: actorOf("assistant", "verified", "silan:brain", { initiatedByActorId: normOwner }),
    target: {
      kind: "run", id: runId,
      label: view?.twoLineReceipt?.actionLine ? sanitizer.redactText(view.twoLineReceipt.actionLine, labelMax) : runId,
      observedVersion: str(event.payload, "runStatus") ?? str(event.payload, "status"),
      currentVersion: liveStatus, currentState: liveStatus,
      superseded: event.type !== "s2.run_settled" && liveStatus !== "running",
      openEndpoint: sanitizer.safeSpaceEndpoint(`/s2/runs/${encodeURIComponent(runId)}`),
    },
    runRef: { runId, fiberId: view?.suspendedFiberId ?? att.suspendedFiberId },
    verifiedStores: ["daemon_events", "executor_attempts"],
    linkedAnnotations: lookups.findLinkedAnnotations([`run:${runId}`, runId], { maxItems: maxAnns }),
  });
}

function projectAuthorityEvent(ctx: ProjectionContext): SpaceActivityEntry | null {
  const { deps, access, event, lookups, sanitizer, labelMax, maxAnns } = ctx;
  const space = access.liveSpace;
  if (event.type === "workspace_grant.created" || event.type === "workspace_grant.revoked") {
    const id = event.entityId ?? str(event.payload, "grantId");
    if (!id) return null;
    const grant = lookups.getWorkspaceGrant(id);
    if (!grant && deps.authorizationMode !== "explicit_default_b") return null;
    const mountLabel = sanitizer.toSafePathLabel(grant?.canonicalMountRoot ?? str(event.payload, "canonicalMountRoot"));
    const persistedGrantActor = resolveVerifiedEventActor(event.payload);
    const normGrantOwner = grant?.ownerActorId
      ? (normalizeCanonicalActorString(grant.ownerActorId).actorId ?? grant.ownerActorId)
      : null;
    // Both human revocation and authority-flip cascades emit workspace_grant.revoked without persisting actorId; never guess.
    const actor =
      persistedGrantActor ??
      (event.type === "workspace_grant.created"
        ? actorOf("human", normGrantOwner ? "verified" : "route_inferred", normGrantOwner)
        : UNKNOWN_ACTOR);
    let anns = lookups.findLinkedAnnotations([`grant:${id}`, id, ...(mountLabel ? [`file:${mountLabel}`, mountLabel] : [])], { maxItems: maxAnns });
    if (ctx.includeAnnotations && event.type === "workspace_grant.revoked" && grant?.revokedReason) {
      anns = withRecordedReason(anns, {
        id: `revoke:${id}`, text: sanitizer.redactText(grant.revokedReason, labelMax),
        actorKind: "unknown", actorId: null, updatedAtMs: grant.revokedAtMs ?? event.timestampMs, maxItems: maxAnns,
      });
    }
    return makeEntry(ctx, {
      category: "authority",
      outcome: event.type === "workspace_grant.revoked" ? "revoked" : "committed",
      actor,
      target: {
        kind: "workspace_grant", id, label: mountLabel,
        observedVersion: grant ? `v${grant.grantVersion}` : null,
        currentVersion: grant ? `v${grant.grantVersion}:${grant.status}` : null,
        currentState: grant?.status ?? (event.type === "workspace_grant.revoked" ? "revoked" : null),
        superseded: event.type === "workspace_grant.created" && grant !== null && grant.status !== "active",
      },
      runRef: { batchId: grant?.sourceBatchId ?? null, fiberId: grant?.sourceFiberId ?? null },
      verifiedStores: grant ? ["daemon_events", "workspace_grant_store"] : ["daemon_events"],
      linkedAnnotations: anns,
    });
  }

  if (event.type === "trust_cell.auto_executed" || event.type === "trust_cell.revoked") {
    const id = event.entityId ?? str(event.payload, "cellId");
    const cell = id ? lookups.getTrustCell(id) : null;
    if (!id || !cell) return null;
    const effId = str(event.payload, "effectId");
    const kEff = effId ? deps.kernel.getEffect(effId) : null;
    const safeTarget = sanitizer.toSafePathLabel(str(event.payload, "targetPath") ?? cell.targetScope);
    const actor =
      resolveVerifiedEventActor(event.payload) ??
      (event.type === "trust_cell.auto_executed"
        ? actorOf(
            "assistant",
            "verified",
            cell.botId ? `bot:${cell.botId}` : (normalizeCanonicalActorString(cell.actorScope).actorId ?? cell.actorScope),
            { botId: cell.botId },
          )
        : str(event.payload, "eventKind") === "human_reject"
          ? actorOf("human", "route_inferred")
          : actorOf("system", "verified", "daemon:trust_cell"));
    let anns = lookups.findLinkedAnnotations([`trust_cell:${id}`, id, ...(safeTarget ? [`file:${safeTarget}`, safeTarget] : [])], { maxItems: maxAnns });
    const reason = str(event.payload, "reason");
    if (ctx.includeAnnotations && event.type === "trust_cell.revoked" && reason) {
      anns = withRecordedReason(anns, {
        id: `trust_revoke:${id}:${event.cursor}`, text: sanitizer.redactText(reason, labelMax),
        actorKind: actor.kind, actorId: actor.actorId, updatedAtMs: event.timestampMs, maxItems: maxAnns,
      });
    }
    return makeEntry(ctx, {
      category: "authority",
      outcome: event.type === "trust_cell.revoked" ? "revoked" : kEff ? mapRing0StateToOutcome(typeof kEff.state === "string" ? kEff.state : null) : "committed",
      actor,
      target: {
        kind: "trust_cell", id, label: safeTarget, observedVersion: `epoch:${event.authorityEpoch}`,
        currentVersion: `state:${cell.state}`, currentState: cell.state,
        superseded: event.type === "trust_cell.auto_executed" && cell.state !== "amortized",
      },
      runRef: { effectId: effId },
      verifiedStores: kEff ? ["daemon_events", "trust_cell_store", "ring0_effects"] : ["daemon_events", "trust_cell_store"],
      linkedAnnotations: anns,
    });
  }

  const botId = event.entityId ?? str(event.payload, "botId");
  if (!botId || lookups.excludedBotIds.has(botId) || (access.effectiveBot && botId !== access.effectiveBot.id)) return null;
  const liveBot = deps.store.bots.getBot(botId);
  if (!liveBot || lookups.isCompartmentShredded(liveBot.compartmentId)) return null;
  const mount = deps.store.bots.listSpaceBots(space.id).find((sb) => sb.botId === botId) ?? null;
  return makeEntry(ctx, {
    category: "authority",
    outcome: event.type === "space_bot.detached" ? "revoked" : "committed",
    actor: resolveVerifiedEventActor(event.payload) ?? actorOf("human", "route_inferred"),
    target: {
      kind: "space_bot", id: botId, label: sanitizer.redactText(liveBot.name, labelMax),
      observedVersion: str(event.payload, "status"), currentVersion: mount?.status ?? "detached",
      currentState: mount?.status ?? "detached",
      superseded: event.type !== "space_bot.detached" && (!mount || mount.status !== "active"),
    },
    verifiedStores: ["daemon_events", "bot_store"],
  });
}

export function projectEventToActivityEntry(params: {
  deps: SpaceActivityDeps;
  access: VerifiedSpaceActivityAccess;
  lookups: SpaceActivityLookups;
  sanitizer: SpaceActivitySanitizer;
  event: DaemonEvent;
  includeArchived: boolean;
  includeAnnotations: boolean;
  compactForAgent: boolean;
  liveFsHashes?: ReadonlyMap<string, string>;
}): SpaceActivityEntry | null {
  const { event, access, lookups } = params;
  if (isEventPreExcluded(event, access, lookups)) return null;

  const ctx: ProjectionContext = {
    ...params,
    labelMax: params.compactForAgent ? 120 : 200,
    maxAnns: params.includeAnnotations ? (params.compactForAgent ? 3 : 6) : 0,
  };

  if (event.type === "note.created" || event.type === "note.updated" || event.type === "note.deleted") return projectNoteEvent(ctx);
  if (event.type.startsWith("canvas.") || event.type.startsWith("surface.")) return projectCanvasEvent(ctx);
  if (event.type.startsWith("batch_coedit.")) return projectBatchEvent(ctx);
  if (event.type === "s2.fiber_suspended" || event.type === "s2.fiber_resumed") return projectFiberEvent(ctx);
  if (event.type.startsWith("effect.")) return projectEffectEvent(ctx, params.liveFsHashes);
  if (event.type.startsWith("s2.run_")) return projectDetachedRunEvent(ctx);
  if (event.type.startsWith("workspace_grant.") || event.type.startsWith("trust_cell.") || event.type.startsWith("space_bot.")) {
    return projectAuthorityEvent(ctx);
  }
  if (
    event.type.startsWith("mandate.") ||
    event.type.startsWith("deliberation.") ||
    event.type.startsWith("commitment.") ||
    event.type.startsWith("margin_note.")
  ) {
    return projectDecisionCommitmentMargin(ctx);
  }
  if (event.type.startsWith("memory.") || event.type.startsWith("synthesis.") || event.type === "provenance.linked" || event.type === "preference.recorded") {
    return projectMemoryAndCognition(ctx);
  }
  return projectRemainingDomainEvents(ctx);
}
