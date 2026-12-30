import type { Context, Hono } from "hono";
import {
  IdSchema,
  PatchNoteBlockBodySchema,
  PERSONAL_KNOWLEDGE_SPACE_ID,
  RestoreNoteRevisionBodySchema,
  type Space,
} from "../../../../packages/contracts/src/index.ts";
import {
  BlockRevisionConflictError,
  HumanBlockProtectedError,
  NoteBlockNotFoundError,
  NoteBoundaryError,
  NoteNotFoundError,
  NoteRevisionNotFoundError,
  NoteValidationError,
  RevisionConflictError,
  type NoteDocument,
} from "../../../../packages/notes/src/index.ts";
import { isCompartmentShreddedAnywhere, isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { collectLiveMemoryExclusions } from "../runtime/bot-turn.ts";
import { getScannerForAuth } from "../runtime/tools.ts";
import {
  inspectSensitiveWritePayload,
  resolveSensitiveWriteFirewall,
} from "../security/sensitive-write-guard.ts";
import {
  getSharedSpaceStrictCompartment,
  listSharedSpaceCompartmentIds,
  markSharedSpaceResponse,
  redactNoteSpacePayload,
} from "../security/shared-space-policy.ts";
import { scheduleNoteOverrideFeedbackFromDiff } from "../services/memory-wiki.ts";
import { ensureMountedFsBaselineSnapshot } from "../services/space-activity-fs-sync.ts";
import type {
  AuthSecurityDeps,
  DaemonAuthContext,
  DaemonVariables,
  RouteMemoryWikiDeps,
  RouteNotesDeps,
  RouteStorageCoreDeps,
  SpaceConversationDeps,
} from "../types.ts";
import {
  isIsolatedCompartmentId,
  isUnrestrictedHuman,
  readRawJsonBody,
  resolveAuthorizedSpaceId,
} from "./helpers.ts";
import {
  deriveVerifiedRouteActor,
  toPersistedActorPayload,
  type VerifiedRouteActorMeta,
} from "./notes.ts";

export type NoteRevisionRouteDeps = Pick<RouteStorageCoreDeps, "kernel" | "store"> &
  Partial<Pick<RouteStorageCoreDeps, "dataDir" | "envelopeStore" | "nowMs">> &
  Pick<AuthSecurityDeps, "scanner" | "getScannerForSpace" | "redactor" | "getRedactorForSpace"> &
  Partial<Pick<AuthSecurityDeps, "kekManager" | "leakFirewall" | "getLeakFirewallForAuth" | "getLeakFirewallForSpace">> &
  Partial<Pick<SpaceConversationDeps, "sharedSpaces">> &
  Pick<RouteMemoryWikiDeps, "memoryStore" | "idleCognitionScheduler"> &
  Pick<RouteNotesDeps, "noteStore">;

const FORBIDDEN_AUTHOR_FIELDS = new Set(["author", "actorId", "attribution"]);

function findForgedAuthorField(value: unknown, depth = 0): string | null {
  if (depth > 8 || value === null || typeof value !== "object") return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = findForgedAuthorField(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_AUTHOR_FIELDS.has(k)) return k;
    const hit = findForgedAuthorField(v, depth + 1);
    if (hit) return hit;
  }
  return null;
}

function parsePositiveIntParam(raw: string | undefined, name: string): { ok: true; value: number } | { ok: false; error: string } {
  if (!raw || !/^\d+$/.test(raw)) {
    return { ok: false, error: `ValidationError: ${name} must be a positive integer` };
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 1) {
    return { ok: false, error: `ValidationError: ${name} must be a positive integer` };
  }
  return { ok: true, value: n };
}

function mapRevisionAndTransclusionError(
  c: Context<{ Variables: DaemonVariables }>,
  err: unknown,
  redact?: { deps: Pick<AuthSecurityDeps, "redactor" | "getRedactorForSpace">; spaceId: string; isSharedSpace: boolean },
) {
  const safe = <T>(body: T): T =>
    redact ? redactNoteSpacePayload(redact.deps, { spaceId: redact.spaceId, isSharedSpace: redact.isSharedSpace }, body) : body;
  if (err instanceof BlockRevisionConflictError) {
    return c.json(
      safe({
        error: err.message,
        code: "revision_conflict",
        noteId: err.noteId,
        blockId: err.blockId,
        expectedRevision: err.expectedRevision,
        actualRevision: err.actualRevision,
        ...(err.expectedBlockRevision !== undefined ? { expectedBlockRevision: err.expectedBlockRevision } : {}),
        actualBlockRevision: err.actualBlockRevision,
        currentBlock: err.currentBlock,
        conflicts: err.conflicts,
      }),
      409,
    );
  }
  if (err instanceof RevisionConflictError) {
    return c.json(
      safe({
        error: err.message,
        code: "revision_conflict",
        noteId: err.noteId,
        expectedRevision: err.expectedRevision,
        actualRevision: err.actualRevision,
        conflicts: err.conflicts,
      }),
      409,
    );
  }
  if (err instanceof HumanBlockProtectedError) {
    return c.json(
      safe({
        error: err.message,
        code: "human_block_protected",
        noteId: err.noteId,
        blockId: err.blockId,
        attemptedBy: err.attemptedBy,
        actualRevision: err.actualRevision,
        conflicts: err.conflicts,
      }),
      403,
    );
  }
  if (err instanceof NoteRevisionNotFoundError) {
    return c.json({ error: err.message, code: "note_revision_not_found" }, 404);
  }
  if (err instanceof NoteBlockNotFoundError) {
    return c.json({ error: err.message, code: "note_block_not_found" }, 404);
  }
  if (err instanceof NoteNotFoundError) {
    return c.json({ error: err.message, code: "note_not_found" }, 404);
  }
  if (err instanceof NoteBoundaryError) {
    return c.json({ error: err.message, code: "note_boundary_violation" }, 403);
  }
  if (err instanceof NoteValidationError) {
    return c.json({ error: err.message, code: "note_validation_error" }, 400);
  }
  return c.json(safe({ error: err instanceof Error ? err.message : "NoteOperationFailed" }), 400);
}

export type EmitMultiCanvasNoteEventDeps = Pick<RouteStorageCoreDeps, "kernel" | "store"> &
  Partial<Pick<AuthSecurityDeps, "kekManager">> &
  Pick<RouteMemoryWikiDeps, "memoryStore"> &
  Pick<RouteNotesDeps, "noteStore">;

/**
 * Emits monotonic `note.updated` events with incremental `updatedBlockIds` & `affectedCanvasIds`
 * for the active space and any other live personal spaces that legitimately mount the edited note
 * and host canvases transcluding the updated block(s).
 */
export function emitMultiCanvasNoteUpdatedEvents(
  deps: EmitMultiCanvasNoteEventDeps,
  params: {
    actorMeta: VerifiedRouteActorMeta;
    primarySpaceId: string;
    note: NoteDocument;
    updatedBlockIds: readonly string[];
    source: string;
    restoredFromRevision?: number;
    preserveStrictLegacyPayloadWhenNoCanvas?: boolean;
  },
): { primaryAffectedCanvasIds: string[]; affectedSpaces: string[] } {
  const {
    actorMeta,
    primarySpaceId,
    note,
    updatedBlockIds,
    source,
    restoredFromRevision,
    preserveStrictLegacyPayloadWhenNoCanvas,
  } = params;
  const primaryIsShared =
    primarySpaceId !== PERSONAL_KNOWLEDGE_SPACE_ID &&
    getSharedSpaceStrictCompartment(deps, primarySpaceId) !== null;

  const excludedCmps = new Set<string>(collectLiveMemoryExclusions(deps).excludedCompartmentIds ?? []);
  const activePersonalSpaceIds = new Set<string>();
  const sharedCmps = new Set<string>(listSharedSpaceCompartmentIds(deps));
  for (const sp of deps.store.listSpaces({ includeArchived: true })) {
    if (sp.lifecycleState === "archived" || sp.status === "dropped" || isSpaceCompartmentShredded(deps, sp)) {
      excludedCmps.add(sp.compartmentId);
      continue;
    }
    if (sp.spaceKind === "shared" || sharedCmps.has(sp.compartmentId)) {
      if (sp.id !== primarySpaceId) excludedCmps.add(sp.compartmentId);
      continue;
    }
    activePersonalSpaceIds.add(sp.id);
  }

  const allowedSpaceIds = primaryIsShared
    ? [primarySpaceId]
    : [...new Set([primarySpaceId, ...activePersonalSpaceIds])];

  const bySpace = deps.noteStore.listAffectedCanvasIdsBySpace({
    noteId: note.id,
    blockIds: updatedBlockIds.length > 0 ? updatedBlockIds : undefined,
    excludedCompartmentIds: [...excludedCmps],
    allowedSpaceIds,
  });

  const targetSpaces = new Set<string>([primarySpaceId]);
  if (!primaryIsShared) {
    if (note.spaceId !== primarySpaceId && activePersonalSpaceIds.has(note.spaceId)) {
      targetSpaces.add(note.spaceId);
    }
    for (const spId of bySpace.keys()) {
      if (activePersonalSpaceIds.has(spId)) targetSpaces.add(spId);
    }
  }

  const authorityEpoch = deps.kernel.getAuthorityEpoch();
  const persistedActor = toPersistedActorPayload(actorMeta);
  const affectedSpaces: string[] = [];

  for (const targetSpaceId of targetSpaces) {
    const affectedCanvasIds = bySpace.get(targetSpaceId) ?? [];
    const targetStrictCmp =
      targetSpaceId !== PERSONAL_KNOWLEDGE_SPACE_ID ? getSharedSpaceStrictCompartment(deps, targetSpaceId) : null;
    // M2: Filter updatedBlockIds strictly by target space's accessible block scope so block-mounted spaces
    // never learn unmounted sibling block IDs.
    const visibleUpdatedBlockIds =
      updatedBlockIds.length > 0
        ? deps.noteStore.filterAccessibleBlockIdsForSpace(note.id, targetSpaceId, updatedBlockIds, {
            strictCompartmentId: targetStrictCmp,
          })
        : [];
    if (targetSpaceId !== primarySpaceId && visibleUpdatedBlockIds.length === 0 && affectedCanvasIds.length === 0) {
      continue;
    }
    const strictLegacyOnly =
      preserveStrictLegacyPayloadWhenNoCanvas === true &&
      targetSpaceId === primarySpaceId &&
      affectedCanvasIds.length === 0 &&
      restoredFromRevision === undefined;
    deps.store.emitEvent({
      type: "note.updated",
      spaceId: targetSpaceId,
      entityId: note.id,
      authorityEpoch,
      payload: strictLegacyOnly
        ? {
            title: note.title,
            revision: note.revision,
            blockCount: note.blocks.length,
            author: actorMeta.author,
            ...persistedActor,
          }
        : {
            title: note.title,
            revision: note.revision,
            blockCount: note.blocks.length,
            author: actorMeta.author,
            ...persistedActor,
            ...(preserveStrictLegacyPayloadWhenNoCanvas ? {} : { source }),
            updatedBlockIds: visibleUpdatedBlockIds,
            affectedCanvasIds,
            ...(restoredFromRevision !== undefined ? { restoredFromRevision } : {}),
            ...(targetSpaceId !== note.spaceId ? { sourceNoteSpaceId: note.spaceId } : {}),
          },
    });
    affectedSpaces.push(targetSpaceId);
  }

  return {
    primaryAffectedCanvasIds: bySpace.get(primarySpaceId) ?? [],
    affectedSpaces,
  };
}

/**
 * Registers zero-SQL Note Revisions Timeline & Cross-Canvas Live Block Transclusion HTTP routes.
 */
export function registerNoteRevisionRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: NoteRevisionRouteDeps,
): void {
  const scanWriteTexts = (
    auth: DaemonAuthContext,
    spaceId: string,
    source: string,
    texts: readonly (string | null | undefined)[],
  ) => {
    const isShared =
      spaceId !== PERSONAL_KNOWLEDGE_SPACE_ID && getSharedSpaceStrictCompartment(deps, spaceId) !== null;
    const scanner = isShared ? deps.getScannerForSpace(spaceId) : getScannerForAuth(deps, auth);
    const firewall = resolveSensitiveWriteFirewall(
      deps,
      auth,
      spaceId === PERSONAL_KNOWLEDGE_SPACE_ID ? null : { id: spaceId, spaceKind: isShared ? "shared" : "personal" },
    );
    const scanRes = inspectSensitiveWritePayload({
      firewall,
      scanner,
      texts,
      sourceKind: "note",
    });
    if (!scanRes.clean) {
      deps.store.emitEvent({
        type: "secret.scan_blocked",
        spaceId,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { source, findingCount: scanRes.findings.length, kinds: scanRes.findings.map((f) => f.kind) },
      });
    }
    return scanRes;
  };

  // H2: Unified space lifecycle / isolation / shredded / tombstoned shared-space guard for BOTH prefixed & unprefixed routes.
  const validateSpaceLifecycleGuard = (
    c: Context<{ Variables: DaemonVariables }>,
    space: Space,
    requireActiveSpace: boolean,
  ): Response | null => {
    if (isIsolatedCompartmentId(space.compartmentId)) {
      return c.json({ error: "IsolatedCompartmentDenied" }, 403);
    }
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json(
        { error: `CompartmentShredded: compartment '${space.compartmentId}' was crypto-shredded` },
        410,
      );
    }
    if (space.spaceKind === "shared" && deps.sharedSpaces?.getSharedSpace(space.id)?.status === "tombstoned") {
      return c.json(
        {
          error: `ShareWithdrawn: incremental sync and shared access are blocked for '${space.id}' after share withdrawal`,
          code: "share_withdrawn",
          shareWithdrawn: true,
        },
        409,
      );
    }
    if (requireActiveSpace && (space.lifecycleState === "archived" || space.status === "dropped")) {
      return c.json({ error: `SpaceArchived: wake space '${space.id}' first` }, 409);
    }
    return null;
  };

  const resolveSpaceAndNoteScope = (
    c: Context<{ Variables: DaemonVariables }>,
    noteId: string,
    routeSpaceId?: string,
    opts?: { requireActiveSpace?: boolean },
  ):
    | { ok: true; spaceId: string; space: Space | null; strictCompartmentId: string | null }
    | { ok: false; res: Response } => {
    const auth = c.get("auth");
    if (routeSpaceId) {
      const scope = resolveAuthorizedSpaceId(auth, routeSpaceId);
      if (!scope.ok) return { ok: false, res: c.json({ error: scope.error }, scope.status) };
      const space = deps.store.getSpace(routeSpaceId);
      if (!space) return { ok: false, res: c.json({ error: "SpaceNotFound" }, 404) };
      const guardRes = validateSpaceLifecycleGuard(c, space, opts?.requireActiveSpace === true);
      if (guardRes) return { ok: false, res: guardRes };
      const strictCompartmentId = getSharedSpaceStrictCompartment(deps, routeSpaceId);
      try {
        const target = deps.noteStore.getNote(noteId, { spaceId: routeSpaceId });
        if (target) {
          if (strictCompartmentId !== null && (target.spaceId !== routeSpaceId || target.compartmentId !== strictCompartmentId)) {
            return { ok: false, res: c.json({ error: "NoteBoundaryViolation", code: "note_boundary_violation" }, 403) };
          }
          if (isCompartmentShreddedAnywhere(deps, target.compartmentId)) {
            return {
              ok: false,
              res: c.json({ error: `CompartmentShredded: compartment '${target.compartmentId}' was crypto-shredded` }, 410),
            };
          }
        }
      } catch (err) {
        if (err instanceof NoteBoundaryError) {
          return { ok: false, res: c.json({ error: err.message, code: "note_boundary_violation" }, 403) };
        }
        throw err;
      }
      markSharedSpaceResponse(c, deps, routeSpaceId);
      ensureMountedFsBaselineSnapshot(deps, space, auth);
      return { ok: true, spaceId: routeSpaceId, space, strictCompartmentId };
    }

    const existing = deps.noteStore.getNote(noteId);
    if (!existing) return { ok: false, res: c.json({ error: "NoteNotFound", code: "note_not_found" }, 404) };
    if (existing.spaceId === PERSONAL_KNOWLEDGE_SPACE_ID) {
      if (!isUnrestrictedHuman(auth)) {
        return {
          ok: false,
          res: c.json({ error: "SovereignGateDenied: personal notes require unrestricted human authority" }, 403),
        };
      }
      if (isCompartmentShreddedAnywhere(deps, existing.compartmentId)) {
        return {
          ok: false,
          res: c.json({ error: `CompartmentShredded: compartment '${existing.compartmentId}' was crypto-shredded` }, 410),
        };
      }
      return { ok: true, spaceId: existing.spaceId, space: null, strictCompartmentId: null };
    }

    const scope = resolveAuthorizedSpaceId(auth, existing.spaceId);
    if (!scope.ok) return { ok: false, res: c.json({ error: scope.error }, scope.status) };
    const space = deps.store.getSpace(existing.spaceId);
    if (!space) return { ok: false, res: c.json({ error: "SpaceNotFound" }, 404) };
    const guardRes = validateSpaceLifecycleGuard(c, space, opts?.requireActiveSpace === true);
    if (guardRes) return { ok: false, res: guardRes };
    if (isCompartmentShreddedAnywhere(deps, existing.compartmentId)) {
      return {
        ok: false,
        res: c.json({ error: `CompartmentShredded: compartment '${existing.compartmentId}' was crypto-shredded` }, 410),
      };
    }
    const strictCompartmentId = getSharedSpaceStrictCompartment(deps, existing.spaceId);
    markSharedSpaceResponse(c, deps, existing.spaceId);
    ensureMountedFsBaselineSnapshot(deps, space, auth);
    return { ok: true, spaceId: existing.spaceId, space, strictCompartmentId };
  };

  // --- Note Revisions Timeline ---

  const handleListRevisions = (c: Context<{ Variables: DaemonVariables }>, routeSpaceId?: string) => {
    const noteId = c.req.param("noteId");
    if (!noteId || !IdSchema.safeParse(noteId).success) {
      return c.json({ error: "NoteNotFound", code: "note_not_found" }, 404);
    }
    const resolved = resolveSpaceAndNoteScope(c, noteId, routeSpaceId);
    if (!resolved.ok) return resolved.res;

    const rawBefore = c.req.query("beforeRevision");
    let beforeRevision: number | undefined;
    if (rawBefore !== undefined && rawBefore !== "") {
      const p = parsePositiveIntParam(rawBefore, "beforeRevision");
      if (!p.ok) return c.json({ error: p.error }, 400);
      beforeRevision = p.value;
    }

    const rawLimit = c.req.query("limit");
    let limit = 50;
    if (rawLimit !== undefined && rawLimit !== "") {
      const p = parsePositiveIntParam(rawLimit, "limit");
      if (!p.ok) return c.json({ error: p.error }, 400);
      limit = Math.min(200, p.value);
    }

    const redactCtx = { deps, spaceId: resolved.spaceId, isSharedSpace: resolved.strictCompartmentId !== null };
    try {
      const res = deps.noteStore.listNoteRevisions(noteId, {
        spaceId: resolved.spaceId,
        strictCompartmentId: resolved.strictCompartmentId,
        beforeRevision,
        limit,
      });
      return c.json(redactNoteSpacePayload(deps, redactCtx, res));
    } catch (err) {
      return mapRevisionAndTransclusionError(c, err, redactCtx);
    }
  };

  const handleGetRevision = (c: Context<{ Variables: DaemonVariables }>, routeSpaceId?: string) => {
    const noteId = c.req.param("noteId");
    if (!noteId || !IdSchema.safeParse(noteId).success) {
      return c.json({ error: "NoteNotFound", code: "note_not_found" }, 404);
    }
    const revParam = parsePositiveIntParam(c.req.param("revision"), "revision");
    if (!revParam.ok) return c.json({ error: revParam.error }, 400);
    const resolved = resolveSpaceAndNoteScope(c, noteId, routeSpaceId);
    if (!resolved.ok) return resolved.res;

    const rawCompare = c.req.query("compareTo");
    let compareTo: number | "current" | null | undefined;
    if (rawCompare !== undefined && rawCompare !== "") {
      if (rawCompare === "current") {
        compareTo = "current";
      } else if (rawCompare === "none") {
        compareTo = null;
      } else {
        const cmpParam = parsePositiveIntParam(rawCompare, "compareTo");
        if (!cmpParam.ok) return c.json({ error: cmpParam.error }, 400);
        compareTo = cmpParam.value;
      }
    }

    const redactCtx = { deps, spaceId: resolved.spaceId, isSharedSpace: resolved.strictCompartmentId !== null };
    try {
      const res = deps.noteStore.getNoteRevision(noteId, revParam.value, {
        spaceId: resolved.spaceId,
        strictCompartmentId: resolved.strictCompartmentId,
        compareTo,
      });
      return c.json(redactNoteSpacePayload(deps, redactCtx, res));
    } catch (err) {
      return mapRevisionAndTransclusionError(c, err, redactCtx);
    }
  };

  const handleRestoreRevision = async (c: Context<{ Variables: DaemonVariables }>, routeSpaceId?: string) => {
    const auth = c.get("auth");
    const noteId = c.req.param("noteId");
    if (!noteId || !IdSchema.safeParse(noteId).success) {
      return c.json({ error: "NoteNotFound", code: "note_not_found" }, 404);
    }
    const revParam = parsePositiveIntParam(c.req.param("revision"), "revision");
    if (!revParam.ok) return c.json({ error: revParam.error }, 400);
    const resolved = resolveSpaceAndNoteScope(c, noteId, routeSpaceId, { requireActiveSpace: true });
    if (!resolved.ok) return resolved.res;

    const rawRead = await readRawJsonBody(c.req.raw);
    if (!rawRead.ok) return c.json({ error: rawRead.error }, 400);
    const forged = findForgedAuthorField(rawRead.raw);
    if (forged) {
      return c.json(
        {
          error: `SovereignGateDenied: client-supplied '${forged}' is forbidden; note authorship is derived strictly from server auth context`,
        },
        403,
      );
    }

    const parsed = RestoreNoteRevisionBodySchema.safeParse(rawRead.raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }

    const redactCtx = { deps, spaceId: resolved.spaceId, isSharedSpace: resolved.strictCompartmentId !== null };
    const priorNote = deps.noteStore.getNote(noteId, { spaceId: resolved.spaceId });
    const allowMountedSpaceRestore = isUnrestrictedHuman(auth);
    // H1: Non-sovereign principals in a mounted space cannot overwrite the owning personal source note via restore.
    if (priorNote && resolved.spaceId !== priorNote.spaceId && !allowMountedSpaceRestore) {
      return c.json(
        {
          error:
            "SovereignGateDenied: restoring a mounted personal note from another space requires unrestricted human authority",
          code: "note_boundary_violation",
        },
        403,
      );
    }

    let targetSnap: ReturnType<typeof deps.noteStore.getNoteRevision>["revision"];
    try {
      // L-NEW-1: Enforce revision mount-scope boundary (e.g. reject block-only mounts with 403) before loading/scanning target snapshot.
      deps.noteStore.listNoteRevisions(noteId, {
        spaceId: resolved.spaceId,
        strictCompartmentId: resolved.strictCompartmentId,
        limit: 1,
      });
      targetSnap = deps.noteStore.getNoteRevision(noteId, revParam.value, {
        spaceId: allowMountedSpaceRestore && priorNote ? priorNote.spaceId : resolved.spaceId,
        strictCompartmentId: resolved.strictCompartmentId,
        compareTo: null,
      }).revision;
    } catch (err) {
      return mapRevisionAndTransclusionError(c, err, redactCtx);
    }

    const scanRes = scanWriteTexts(auth, resolved.spaceId, "note.restore", [
      targetSnap.title,
      parsed.data.changeSummary,
      ...targetSnap.tags,
      ...targetSnap.blocks.flatMap((b) => [b.content, b.sourceRef]),
    ]);
    if (!scanRes.clean) {
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }

    const actorMeta = deriveVerifiedRouteActor(auth);
    try {
      const restored = deps.noteStore.restoreNoteRevision(noteId, revParam.value, {
        baseRevision: parsed.data.baseRevision,
        author: actorMeta.author,
        actorId: actorMeta.actorId,
        actorKind: actorMeta.actorKind,
        spaceId: resolved.spaceId,
        strictCompartmentId: resolved.strictCompartmentId,
        allowMountedSpaceRestore,
        changeSummary: parsed.data.changeSummary,
        nowMs: deps.nowMs?.(),
      });

      const changedBlockIds = new Set<string>();
      const prevMap = new Map((priorNote?.blocks ?? []).map((b) => [b.id, b.contentHash]));
      const nextMap = new Map(restored.note.blocks.map((b) => [b.id, b.contentHash]));
      for (const [id, hash] of prevMap.entries()) {
        if (nextMap.get(id) !== hash) changedBlockIds.add(id);
      }
      for (const [id, hash] of nextMap.entries()) {
        if (prevMap.get(id) !== hash) changedBlockIds.add(id);
      }

      emitMultiCanvasNoteUpdatedEvents(deps, {
        actorMeta,
        primarySpaceId: resolved.spaceId,
        note: restored.note,
        updatedBlockIds: [...changedBlockIds],
        source: "restore",
        restoredFromRevision: restored.restoredFromRevision,
      });

      if (priorNote && actorMeta.author === "user" && resolved.spaceId !== PERSONAL_KNOWLEDGE_SPACE_ID) {
        scheduleNoteOverrideFeedbackFromDiff(deps, {
          auth,
          spaceId: resolved.spaceId,
          priorNote,
          updatedNote: restored.note,
        });
      }
      if (actorMeta.author === "user") {
        deps.idleCognitionScheduler?.recordHumanNoteEdit(
          resolved.spaceId,
          restored.note.id,
          [...changedBlockIds],
        );
      }
      return c.json(redactNoteSpacePayload(deps, redactCtx, restored));
    } catch (err) {
      return mapRevisionAndTransclusionError(c, err, redactCtx);
    }
  };

  app.get("/api/spaces/:spaceId/notes/:noteId/revisions", (c) => handleListRevisions(c, c.req.param("spaceId")));
  app.get("/api/spaces/:spaceId/notes/:noteId/revisions/:revision", (c) => handleGetRevision(c, c.req.param("spaceId")));
  app.post("/api/spaces/:spaceId/notes/:noteId/revisions/:revision/restore", (c) =>
    handleRestoreRevision(c, c.req.param("spaceId")),
  );
  app.get("/api/notes/:noteId/revisions", (c) => handleListRevisions(c));
  app.get("/api/notes/:noteId/revisions/:revision", (c) => handleGetRevision(c));
  app.post("/api/notes/:noteId/revisions/:revision/restore", (c) => handleRestoreRevision(c));

  // --- Block References / Backlinks ---

  const handleListBlockReferences = (c: Context<{ Variables: DaemonVariables }>) => {
    const auth = c.get("auth");
    const spaceId = c.req.param("spaceId");
    const noteId = c.req.param("noteId");
    const blockId = c.req.param("blockId");
    if (!noteId || !IdSchema.safeParse(noteId).success || !blockId || !IdSchema.safeParse(blockId).success) {
      return c.json({ error: "InvalidNoteOrBlockId" }, 400);
    }
    const resolved = resolveSpaceAndNoteScope(c, noteId, spaceId);
    if (!resolved.ok) return resolved.res;

    const excludedCmps = new Set<string>(collectLiveMemoryExclusions(deps).excludedCompartmentIds ?? []);
    const allowedSpaces: string[] = [];
    if (resolved.strictCompartmentId !== null || !isUnrestrictedHuman(auth)) {
      allowedSpaces.push(resolved.spaceId);
    } else {
      const sharedCmps = new Set<string>(listSharedSpaceCompartmentIds(deps));
      for (const sp of deps.store.listSpaces({ includeArchived: true })) {
        if (sp.lifecycleState === "archived" || sp.status === "dropped" || isSpaceCompartmentShredded(deps, sp)) {
          excludedCmps.add(sp.compartmentId);
          continue;
        }
        if (sp.spaceKind === "shared" || sharedCmps.has(sp.compartmentId)) {
          excludedCmps.add(sp.compartmentId);
          continue;
        }
        allowedSpaces.push(sp.id);
      }
    }

    const redactCtx = { deps, spaceId: resolved.spaceId, isSharedSpace: resolved.strictCompartmentId !== null };
    try {
      const references = deps.noteStore.listBlockCanvasReferences(noteId, blockId, {
        spaceId: resolved.spaceId,
        strictCompartmentId: resolved.strictCompartmentId,
        allowedSpaceIds: allowedSpaces,
        excludedCompartmentIds: [...excludedCmps],
      });
      return c.json(
        redactNoteSpacePayload(deps, redactCtx, {
          noteId,
          blockId,
          spaceId: resolved.spaceId,
          references,
        }),
      );
    } catch (err) {
      return mapRevisionAndTransclusionError(c, err, redactCtx);
    }
  };

  app.get("/api/spaces/:spaceId/notes/:noteId/blocks/:blockId/references", handleListBlockReferences);
  app.get("/api/spaces/:spaceId/notes/:noteId/blocks/:blockId/backlinks", handleListBlockReferences);

  // --- Shared In-Place Block Write-Through Primitive ---

  const executeBlockTransclusionEdit = async (
    c: Context<{ Variables: DaemonVariables }>,
    params: { spaceId: string; noteId: string; blockId: string },
  ) => {
    const auth = c.get("auth");
    const resolved = resolveSpaceAndNoteScope(c, params.noteId, params.spaceId, { requireActiveSpace: true });
    if (!resolved.ok) return resolved.res;

    const rawRead = await readRawJsonBody(c.req.raw);
    if (!rawRead.ok) return c.json({ error: rawRead.error }, 400);
    const forged = findForgedAuthorField(rawRead.raw);
    if (forged) {
      return c.json(
        {
          error: `SovereignGateDenied: client-supplied '${forged}' is forbidden; block authorship is derived strictly from server auth context`,
        },
        403,
      );
    }

    const parsed = PatchNoteBlockBodySchema.safeParse(rawRead.raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }

    const scanRes = scanWriteTexts(auth, resolved.spaceId, "note.block_transclusion_edit", [
      parsed.data.content,
      parsed.data.sourceRef,
      parsed.data.changeSummary,
    ]);
    if (!scanRes.clean) {
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }

    const actorMeta = deriveVerifiedRouteActor(auth);
    const priorNote =
      actorMeta.author === "user" && resolved.spaceId !== PERSONAL_KNOWLEDGE_SPACE_ID
        ? deps.noteStore.getNote(params.noteId, { spaceId: resolved.spaceId })
        : null;

    const redactCtx = { deps, spaceId: resolved.spaceId, isSharedSpace: resolved.strictCompartmentId !== null };
    try {
      const result = deps.noteStore.patchNoteBlock(params.noteId, params.blockId, {
        spaceId: resolved.spaceId,
        strictCompartmentId: resolved.strictCompartmentId,
        baseBlockRevision: parsed.data.baseBlockRevision,
        baseNoteRevision: parsed.data.baseNoteRevision,
        content: parsed.data.content,
        kind: parsed.data.kind,
        headingLevel: parsed.data.headingLevel,
        sourceRef: parsed.data.sourceRef,
        author: actorMeta.author,
        actorId: actorMeta.actorId,
        actorKind: actorMeta.actorKind,
        sourceKind: "block_transclusion_edit",
        changeSummary: parsed.data.changeSummary,
        nowMs: deps.nowMs?.(),
      });

      const broadcast = emitMultiCanvasNoteUpdatedEvents(deps, {
        actorMeta,
        primarySpaceId: resolved.spaceId,
        note: result.note,
        updatedBlockIds: [params.blockId],
        source: "block_transclusion_edit",
      });

      if (priorNote) {
        // H-NEW-1: Diff ONLY the edited block so unmounted sibling AI blocks on block-only mounts never leak into Space override feedback.
        const priorEdited = priorNote.blocks.find((b) => b.id === params.blockId);
        scheduleNoteOverrideFeedbackFromDiff(deps, {
          auth,
          spaceId: resolved.spaceId,
          priorNote: { ...priorNote, blocks: priorEdited ? [priorEdited] : [] },
          updatedNote: { ...result.note, blocks: [result.block] },
        });
      }
      if (actorMeta.author === "user") {
        deps.idleCognitionScheduler?.recordHumanNoteEdit(resolved.spaceId, result.note.id, [params.blockId]);
      }

      return c.json(
        redactNoteSpacePayload(deps, redactCtx, {
          note: result.note,
          block: result.block,
          updatedBlockIds: [params.blockId],
          affectedCanvasIds: broadcast.primaryAffectedCanvasIds,
        }),
      );
    } catch (err) {
      return mapRevisionAndTransclusionError(c, err, redactCtx);
    }
  };

  app.patch("/api/spaces/:spaceId/notes/:noteId/blocks/:blockId", async (c) => {
    const spaceId = c.req.param("spaceId");
    const noteId = c.req.param("noteId");
    const blockId = c.req.param("blockId");
    if (!noteId || !IdSchema.safeParse(noteId).success || !blockId || !IdSchema.safeParse(blockId).success) {
      return c.json({ error: "InvalidNoteOrBlockId" }, 400);
    }
    return executeBlockTransclusionEdit(c, { spaceId, noteId, blockId });
  });

  app.patch("/api/spaces/:spaceId/canvases/:canvasId/nodes/:nodeId/transclusion", async (c) => {
    const auth = c.get("auth");
    const spaceId = c.req.param("spaceId");
    const canvasId = c.req.param("canvasId");
    const nodeId = c.req.param("nodeId");

    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    const guardRes = validateSpaceLifecycleGuard(c, space, true);
    if (guardRes) return guardRes;

    let canvas;
    try {
      canvas = deps.noteStore.getCanvas(canvasId, { spaceId: space.id });
    } catch (err) {
      return mapRevisionAndTransclusionError(c, err);
    }
    if (!canvas) return c.json({ error: "CanvasNotFound", code: "canvas_not_found" }, 404);

    const node = canvas.nodes.find((n) => n.id === nodeId);
    if (!node) return c.json({ error: "CanvasNodeNotFound", code: "canvas_node_not_found" }, 404);

    const refNoteId = node.silan?.refNoteId;
    const refBlockId = node.silan?.refBlockId;
    if (!refNoteId || !refBlockId) {
      return c.json(
        { error: "NotBlockTransclusionNode: canvas node does not reference a note block", code: "not_transclusion_node" },
        400,
      );
    }

    return executeBlockTransclusionEdit(c, {
      spaceId: space.id,
      noteId: refNoteId,
      blockId: refBlockId,
    });
  });
}
