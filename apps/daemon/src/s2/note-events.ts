import {
  BatchCoEditManifestSchema,
  PERSONAL_KNOWLEDGE_SPACE_ID,
  type NoteBlockAuthor,
} from "../../../../packages/contracts/src/index.ts";
import type { NoteDocument } from "../../../../packages/notes/src/index.ts";
import { scrubSecretPatterns } from "../../../../packages/secrets/src/index.ts";
import type { RouteSafeDaemonDeps } from "../types.ts";

export type S2NoteUpdateSource = "note_patch_blocks" | "batch_apply" | "batch_restore";

export interface S2NoteEventEmitFailure {
  readonly source: S2NoteUpdateSource;
  readonly noteId: string;
  readonly spaceId: string;
  readonly revision: number;
  readonly error: unknown;
}

export interface S2NoteVerifiedActorMeta {
  readonly author?: NoteBlockAuthor;
  readonly actorKind: "human" | "assistant" | "system";
  readonly actorId: string | null;
  readonly actorCertainty: "verified" | "route_inferred";
  readonly botId: string | null;
  readonly initiatedByActorId: string | null;
}

export interface EmitS2NoteUpdatedParams {
  readonly deps: Pick<RouteSafeDaemonDeps, "store" | "kernel"> &
    Partial<Pick<RouteSafeDaemonDeps, "envelopeStore" | "activeS2RunAborts" | "noteStore" | "memoryStore" | "kekManager">>;
  readonly notes: readonly NoteDocument[];
  readonly source: S2NoteUpdateSource;
  readonly primarySpaceId?: string;
  readonly updatedBlockIdsByNote?: ReadonlyMap<string, readonly string[]>;
  readonly actor?: S2NoteVerifiedActorMeta;
  readonly redactErrorMessage?: (text: string) => string;
  readonly onError?: (failure: S2NoteEventEmitFailure) => void;
}

export interface EmitS2NoteUpdatedResult {
  readonly emitted: number;
  readonly failures: S2NoteEventEmitFailure[];
}

function normalizeS2ActorString(raw: string): { kind: "human" | "assistant" | "system"; actorId: string; botId: string | null } {
  const trimmed = raw.trim();
  if (trimmed.startsWith("human:")) {
    const clean = trimmed.replace(/^(?:human:)+/, "").trim() || "unknown";
    return { kind: "human", actorId: `human:${clean}`, botId: null };
  }
  const stripped = trimmed.replace(/^(?:agent:)+/, "").trim() || "unknown";
  if (stripped.startsWith("bot:")) {
    const botId = stripped.replace(/^(?:bot:)+/, "").trim() || "unknown";
    return { kind: "assistant", actorId: `bot:${botId}`, botId };
  }
  if (stripped.startsWith("silan:")) {
    const tail = stripped.replace(/^(?:silan:)+/, "").trim() || "brain";
    return { kind: "assistant", actorId: `silan:${tail}`, botId: null };
  }
  if (stripped.startsWith("persona:")) {
    const tail = stripped.replace(/^(?:persona:)+/, "").trim() || "unknown";
    return { kind: "assistant", actorId: `persona:${tail}`, botId: null };
  }
  if (stripped.startsWith("daemon:") || stripped.startsWith("system:")) {
    return { kind: "system", actorId: stripped, botId: null };
  }
  return { kind: "assistant", actorId: `agent:${stripped.replace(/^(?:human:)+/, "").trim() || "unknown"}`, botId: null };
}

function deriveActorFromNoteHeadOrRuntime(
  deps: EmitS2NoteUpdatedParams["deps"],
  note: NoteDocument,
  source: S2NoteUpdateSource,
): S2NoteVerifiedActorMeta | null {
  if (source !== "batch_restore") {
    const revBlocks = note.blocks.filter((b) => b.attribution.revision === note.revision);
    const seen = new Map<string, S2NoteVerifiedActorMeta>();
    for (const blk of revBlocks) {
      const norm = normalizeS2ActorString(blk.attribution.actorId);
      let meta: S2NoteVerifiedActorMeta;
      if (blk.author === "user") {
        meta = {
          author: "user",
          actorKind: "human",
          actorId: norm.kind === "human" ? norm.actorId : `human:${norm.actorId}`,
          actorCertainty: "verified",
          botId: null,
          initiatedByActorId: null,
        };
      } else {
        const initiatedBy = norm.kind === "human" ? norm.actorId : null;
        meta = {
          author: blk.author,
          actorKind: "assistant",
          actorId: initiatedBy ? (blk.author === "silan" ? "silan:brain" : "agent:persona") : norm.actorId,
          actorCertainty: "verified",
          botId: norm.botId,
          initiatedByActorId: initiatedBy,
        };
      }
      seen.set(`${meta.actorKind}\0${meta.actorId ?? ""}\0${meta.initiatedByActorId ?? ""}`, meta);
    }
    if (seen.size === 1) return [...seen.values()][0]!;
  }

  if (deps.envelopeStore) {
    try {
      const artIds = deps.envelopeStore.listCompartmentArtifactIds(note.compartmentId, "sessions", "batch_");
      for (const artId of artIds) {
        const raw = deps.envelopeStore.loadCompartmentArtifact<unknown>(note.compartmentId, "sessions", artId);
        const parsed = BatchCoEditManifestSchema.safeParse(raw);
        if (!parsed.success || parsed.data.spaceId !== note.spaceId) continue;
        const m = parsed.data;
        if (
          source === "batch_apply" &&
          (m.status === "committing" || m.status === "staged") &&
          m.notes.some((n) => n.noteId === note.id && n.baseRevision + 1 === note.revision)
        ) {
          const scopeNorm = normalizeS2ActorString(m.botId ? `bot:${m.botId}` : m.actorScope);
          const initNorm = m.actorId !== m.actorScope ? normalizeS2ActorString(m.actorId) : null;
          return {
            author: m.noteAuthor,
            actorKind: "assistant",
            actorId: scopeNorm.actorId,
            actorCertainty: "verified",
            botId: m.botId ?? scopeNorm.botId,
            initiatedByActorId: initNorm ? initNorm.actorId : null,
          };
        }
        if (
          source === "batch_restore" &&
          m.priorNoteSnapshots.some((s) => s.noteId === note.id && s.newRevision + 1 === note.revision)
        ) {
          if (m.status === "committed") {
            return {
              actorKind: "human",
              actorId: null,
              actorCertainty: "route_inferred",
              botId: null,
              initiatedByActorId: null,
            };
          }
          return {
            actorKind: "system",
            actorId: "daemon:s2_rollback",
            actorCertainty: "verified",
            botId: null,
            initiatedByActorId: null,
          };
        }
      }
    } catch {
      /* best-effort manifest lookup */
    }
  }

  if (source === "note_patch_blocks") {
    if (deps.activeS2RunAborts) {
      const spaceRuns = [...deps.activeS2RunAborts.values()].filter((r) => r.spaceId === note.spaceId);
      if (spaceRuns.length === 1) {
        const r = spaceRuns[0]!;
        const ownerNorm = r.ownerActorId ? normalizeS2ActorString(r.ownerActorId) : null;
        return {
          author: r.botId ? "persona" : "silan",
          actorKind: "assistant",
          actorId: r.botId ? `bot:${r.botId}` : "silan:brain",
          actorCertainty: "verified",
          botId: r.botId ?? null,
          initiatedByActorId: ownerNorm?.kind === "human" ? ownerNorm.actorId : null,
        };
      }
    }
    return {
      author: "silan",
      actorKind: "assistant",
      actorId: "silan:brain",
      actorCertainty: "verified",
      botId: null,
      initiatedByActorId: null,
    };
  }

  return null;
}

function reportNoteUpdatedEmitFailure(
  failure: S2NoteEventEmitFailure,
  redactErrorMessage?: (text: string) => string,
): void {
  const rawMessage = failure.error instanceof Error ? failure.error.message : String(failure.error);
  const safeMessage = redactErrorMessage ? redactErrorMessage(rawMessage) : scrubSecretPatterns(rawMessage);
  console.error(
    `[silan:s2] post-commit note.updated emit failed (${failure.source}) note=${failure.noteId} space=${failure.spaceId} revision=${failure.revision}: ${safeMessage}`,
  );
}

/**
 * Emits `note.updated` daemon events persisting the verified actor at commit time
 * (`{ title, revision, blockCount, author?, actorKind, actorId, actorCertainty, botId, initiatedByActorId }`)
 * so subsequent edits or block deletions never erase historical revision authorship.
 */
export function emitS2NoteUpdatedEvents(params: EmitS2NoteUpdatedParams): EmitS2NoteUpdatedResult {
  const { deps, notes, source, redactErrorMessage, onError } = params;
  if (notes.length === 0) return { emitted: 0, failures: [] };

  let emitted = 0;
  const failures: S2NoteEventEmitFailure[] = [];

  for (const note of notes) {
    try {
      const authorityEpoch = deps.kernel.getAuthorityEpoch();
      const actorMeta = params.actor ?? deriveActorFromNoteHeadOrRuntime(deps, note, source);
      const primarySpaceId = params.primarySpaceId ?? note.spaceId;
      const rawUpdatedBlockIds = params.updatedBlockIdsByNote?.get(note.id) ?? [];

      const actorFields = actorMeta
        ? {
            ...(actorMeta.author ? { author: actorMeta.author } : {}),
            actorKind: actorMeta.actorKind,
            actorId: actorMeta.actorId,
            actorCertainty: actorMeta.actorCertainty,
            botId: actorMeta.botId,
            initiatedByActorId: actorMeta.initiatedByActorId,
          }
        : {};

      const primarySpace =
        primarySpaceId !== PERSONAL_KNOWLEDGE_SPACE_ID ? deps.store.getSpace(primarySpaceId) : undefined;
      const primaryIsShared = primarySpace?.spaceKind === "shared";

      let bySpace = new Map<string, string[]>();
      const activePersonalSpaceIds = new Set<string>();
      const spaceById = new Map<string, { spaceKind: string; compartmentId: string }>();
      if (deps.noteStore) {
        const excludedCmps = new Set<string>();
        for (const sp of deps.store.listSpaces({ includeArchived: true })) {
          spaceById.set(sp.id, { spaceKind: sp.spaceKind, compartmentId: sp.compartmentId });
          const shredded =
            deps.store.isCompartmentShredded(sp.compartmentId) ||
            Boolean(deps.memoryStore?.isCompartmentShredded(sp.compartmentId));
          if (sp.lifecycleState === "archived" || sp.status === "dropped" || shredded) {
            excludedCmps.add(sp.compartmentId);
            continue;
          }
          if (sp.spaceKind === "shared") {
            if (sp.id !== primarySpaceId) excludedCmps.add(sp.compartmentId);
            continue;
          }
          activePersonalSpaceIds.add(sp.id);
        }
        const allowedSpaceIds = primaryIsShared
          ? [primarySpaceId]
          : [...new Set([primarySpaceId, ...activePersonalSpaceIds])];
        bySpace = deps.noteStore.listAffectedCanvasIdsBySpace({
          noteId: note.id,
          blockIds: rawUpdatedBlockIds.length > 0 ? rawUpdatedBlockIds : undefined,
          excludedCompartmentIds: [...excludedCmps],
          allowedSpaceIds,
        });
      }

      const targetSpaces = new Set<string>([primarySpaceId]);
      if (!primaryIsShared) {
        if (note.spaceId !== primarySpaceId && activePersonalSpaceIds.has(note.spaceId)) {
          targetSpaces.add(note.spaceId);
        }
        for (const spId of bySpace.keys()) {
          if (activePersonalSpaceIds.has(spId)) targetSpaces.add(spId);
        }
      }

      for (const targetSpaceId of targetSpaces) {
        const affectedCanvasIds = bySpace.get(targetSpaceId) ?? [];
        const targetMeta = spaceById.get(targetSpaceId);
        const targetStrictCmp = targetMeta?.spaceKind === "shared" ? targetMeta.compartmentId : null;
        const visibleUpdatedBlockIds =
          deps.noteStore && rawUpdatedBlockIds.length > 0
            ? deps.noteStore.filterAccessibleBlockIdsForSpace(note.id, targetSpaceId, rawUpdatedBlockIds, {
                strictCompartmentId: targetStrictCmp,
              })
            : [...rawUpdatedBlockIds];

        if (targetSpaceId !== primarySpaceId && visibleUpdatedBlockIds.length === 0 && affectedCanvasIds.length === 0) {
          continue;
        }
        const legacyOnly = targetSpaceId === primarySpaceId && affectedCanvasIds.length === 0;
        deps.store.emitEvent({
          type: "note.updated",
          spaceId: targetSpaceId,
          entityId: note.id,
          authorityEpoch,
          payload: legacyOnly
            ? {
                title: note.title,
                revision: note.revision,
                blockCount: note.blocks.length,
                ...actorFields,
              }
            : {
                title: note.title,
                revision: note.revision,
                blockCount: note.blocks.length,
                ...actorFields,
                updatedBlockIds: visibleUpdatedBlockIds,
                affectedCanvasIds,
                ...(targetSpaceId !== note.spaceId ? { sourceNoteSpaceId: note.spaceId } : {}),
              },
        });
        emitted += 1;
      }
    } catch (error) {
      const failure: S2NoteEventEmitFailure = {
        source,
        noteId: note.id,
        spaceId: note.spaceId,
        revision: note.revision,
        error,
      };
      failures.push(failure);
      if (onError) onError(failure);
      else reportNoteUpdatedEmitFailure(failure, redactErrorMessage);
    }
  }

  return { emitted, failures };
}
