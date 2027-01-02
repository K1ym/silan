import type { Context, Hono } from "hono";
import { z } from "zod";
import {
  IdSchema,
  NOTE_BLOCK_KINDS,
  PERSONAL_CHAT_SPACE_ALIAS,
  PERSONAL_INBOX_SPACE_ID,
  PERSONAL_INBOX_SYSTEM_TAG,
  PERSONAL_KNOWLEDGE_SPACE_ID,
  SpaceIdSchema,
  type NoteBlockAuthor,
} from "../../../../packages/contracts/src/index.ts";
import {
  HumanBlockProtectedError,
  NoteBoundaryError,
  NoteNotFoundError,
  NoteValidationError,
  RevisionConflictError,
  type NoteEditOp,
} from "../../../../packages/notes/src/index.ts";
import {
  isUnrestrictedHuman,
  readRawJsonBody,
  resolveAuthorizedSpaceId,
} from "./helpers.ts";
import { emitMultiCanvasNoteUpdatedEvents } from "./note-revisions.ts";
import { isCompartmentShreddedAnywhere, isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { collectLiveMemoryExclusions } from "../runtime/bot-turn.ts";
import { getScannerForAuth } from "../runtime/tools.ts";
import {
  inspectSensitiveWritePayload,
  resolveSensitiveWriteFirewall,
} from "../security/sensitive-write-guard.ts";
import { getSharedSpaceStrictCompartment, markSharedSpaceResponse } from "../security/shared-space-policy.ts";
import { scheduleNoteOverrideFeedbackFromDiff } from "../services/memory-wiki.ts";
import { ensureMountedFsBaselineSnapshot } from "../services/space-activity-fs-sync.ts";
import type {
  AuthSecurityDeps,
  DaemonAuthContext,
  DaemonVariables,
  RouteMemoryWikiDeps,
  RouteNotesDeps,
  RouteStorageCoreDeps,
} from "../types.ts";

type NoteRouteDeps = Pick<RouteStorageCoreDeps, "kernel" | "store"> &
  Partial<Pick<RouteStorageCoreDeps, "dataDir" | "envelopeStore" | "nowMs">> &
  Pick<AuthSecurityDeps, "scanner" | "getScannerForSpace"> &
  Partial<Pick<AuthSecurityDeps, "kekManager" | "leakFirewall" | "getLeakFirewallForAuth" | "getLeakFirewallForSpace">> &
  Pick<RouteMemoryWikiDeps, "memoryStore" | "marginNoteStore" | "idleCognitionScheduler"> &
  Pick<RouteNotesDeps, "noteStore">;

const NoteBlockKindSchema = z.enum(NOTE_BLOCK_KINDS);

/** Strictly omits `author` and `actorId` — block authorship is ALWAYS derived server-side from DaemonAuthContext. */
const HttpNoteBlockDraftSchema = z
  .object({
    id: IdSchema.optional(),
    kind: NoteBlockKindSchema,
    headingLevel: z.number().int().min(1).max(6).nullable().optional(),
    content: z.string().max(64_000),
    sourceRef: z.string().trim().min(1).max(512).optional(),
  })
  .strict();

const CreateNoteBodySchema = z
  .object({
    id: IdSchema.optional(),
    title: z.string().trim().min(1).max(300),
    blocks: z.array(HttpNoteBlockDraftSchema).max(2048).optional(),
    markdown: z.string().max(2_000_000).optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.blocks !== undefined && v.markdown !== undefined) {
      ctx.addIssue({ code: "custom", message: "Provide either 'blocks' or 'markdown', not both" });
    }
  });

const HttpNoteEditOpSchema = z.discriminatedUnion("op", [
  z
    .object({
      op: z.literal("insert"),
      id: IdSchema.optional(),
      afterBlockId: IdSchema.nullable().optional(),
      kind: NoteBlockKindSchema,
      headingLevel: z.number().int().min(1).max(6).nullable().optional(),
      content: z.string().max(64_000),
      sourceRef: z.string().trim().min(1).max(512).optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("update"),
      blockId: IdSchema,
      content: z.string().max(64_000),
      kind: NoteBlockKindSchema.optional(),
      headingLevel: z.number().int().min(1).max(6).nullable().optional(),
      sourceRef: z.string().trim().min(1).max(512).optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal("delete"),
      blockId: IdSchema,
    })
    .strict(),
  z
    .object({
      op: z.literal("move"),
      blockId: IdSchema,
      afterBlockId: IdSchema.nullable(),
    })
    .strict(),
]);

const EditNoteBodySchema = z
  .object({
    baseRevision: z.number().int().min(1),
    title: z.string().trim().min(1).max(300).optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
    operations: z.array(HttpNoteEditOpSchema).min(1).max(256),
  })
  .strict();

const ImportMarkdownBodySchema = z
  .object({
    baseRevision: z.number().int().min(1),
    markdown: z.string().max(2_000_000),
    title: z.string().trim().min(1).max(300).optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
  })
  .strict();

const MoveNoteBodySchema = z
  .object({
    targetSpaceId: SpaceIdSchema,
  })
  .strict();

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

export interface VerifiedRouteActorMeta {
  readonly author: NoteBlockAuthor;
  readonly actorKind: "human" | "assistant";
  readonly actorId: string;
  readonly actorCertainty: "verified";
  readonly botId: string | null;
  readonly initiatedByActorId: string | null;
}

export interface PersistedVerifiedActorPayload {
  readonly actorKind: "human" | "assistant";
  readonly actorId: string;
  readonly actorCertainty: "verified";
  readonly botId: string | null;
  readonly initiatedByActorId: string | null;
}

/**
 * Derives canonical, prefix-deduplicated actor metadata strictly from server-verified DaemonAuthContext.
 * Never produces double prefixes (`human:human:...`, `agent:bot:...`, `agent:silan:...`), and
 * non-human principals NEVER receive `author: "user"` or `actorKind: "human"`.
 */
export function deriveVerifiedRouteActor(auth: DaemonAuthContext): VerifiedRouteActorMeta {
  const rawPrincipal = (auth.principal ?? "unknown").trim() || "unknown";
  if (auth.isHuman === true) {
    const cleanHuman = rawPrincipal.replace(/^(?:human:)+/, "").trim() || "unknown";
    const actorId =
      cleanHuman.startsWith("bot:") || cleanHuman.startsWith("silan:")
        ? `human:${cleanHuman.replace(/^(?:bot:|silan:)+/, "").trim() || "unknown"}`
        : `human:${cleanHuman}`;
    return {
      author: "user",
      actorKind: "human",
      actorId,
      actorCertainty: "verified",
      botId: null,
      initiatedByActorId: null,
    };
  }

  const stripped = rawPrincipal.replace(/^(?:agent:)+/, "").trim() || "unknown";
  if (stripped.startsWith("bot:")) {
    const botId = stripped.replace(/^(?:bot:)+/, "").trim() || "unknown";
    return {
      author: "silan",
      actorKind: "assistant",
      actorId: `bot:${botId}`,
      actorCertainty: "verified",
      botId,
      initiatedByActorId: null,
    };
  }
  if (stripped.startsWith("silan:")) {
    const tail = stripped.replace(/^(?:silan:)+/, "").trim() || "brain";
    return {
      author: "silan",
      actorKind: "assistant",
      actorId: `silan:${tail}`,
      actorCertainty: "verified",
      botId: null,
      initiatedByActorId: null,
    };
  }
  if (stripped.startsWith("persona:") || stripped.toLowerCase().startsWith("persona:")) {
    const tail = stripped.replace(/^(?:persona:)+/i, "").trim() || "unknown";
    return {
      author: "persona",
      actorKind: "assistant",
      actorId: `persona:${tail}`,
      actorCertainty: "verified",
      botId: null,
      initiatedByActorId: null,
    };
  }
  const safeAgent = stripped.replace(/^(?:human:)+/, "").trim() || "unknown";
  return {
    author: "silan",
    actorKind: "assistant",
    actorId: `agent:${safeAgent}`,
    actorCertainty: "verified",
    botId: null,
    initiatedByActorId: null,
  };
}

export function toPersistedActorPayload(meta: VerifiedRouteActorMeta): PersistedVerifiedActorPayload {
  return {
    actorKind: meta.actorKind,
    actorId: meta.actorId,
    actorCertainty: meta.actorCertainty,
    botId: meta.botId,
    initiatedByActorId: meta.initiatedByActorId,
  };
}

/**
 * Derives canonical note authorship strictly from server-verified DaemonAuthContext.
 * Non-human principals NEVER receive `author: "user"`.
 */
export function deriveNoteAuthor(auth: DaemonAuthContext): { author: NoteBlockAuthor; actorId: string } {
  const verified = deriveVerifiedRouteActor(auth);
  return { author: verified.author, actorId: verified.actorId };
}

function mapNoteError(c: Context<{ Variables: DaemonVariables }>, err: unknown) {
  if (err instanceof RevisionConflictError) {
    return c.json(
      {
        error: err.message,
        code: "revision_conflict",
        noteId: err.noteId,
        expectedRevision: err.expectedRevision,
        actualRevision: err.actualRevision,
        conflicts: err.conflicts,
      },
      409,
    );
  }
  if (err instanceof HumanBlockProtectedError) {
    return c.json(
      {
        error: err.message,
        code: "human_block_protected",
        noteId: err.noteId,
        blockId: err.blockId,
        attemptedBy: err.attemptedBy,
        actualRevision: err.actualRevision,
        conflicts: err.conflicts,
      },
      403,
    );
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
  return c.json({ error: err instanceof Error ? err.message : "NoteOperationFailed" }, 400);
}

/**
 * Ring-1.5 Living Notes HTTP routes (`F-01.06`):
 * optimistic locking (`409` with diff), server-derived block authorship, bidirectional Markdown,
 * and lossless section catalog reads.
 */
export function registerNoteRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: NoteRouteDeps,
): void {
  const scanText = (
    auth: DaemonAuthContext,
    spaceId: string,
    source: string,
    texts: readonly (string | null | undefined)[],
    sourceKind: "note" | "export" = "note",
  ) => {
    const isShared = getSharedSpaceStrictCompartment(deps, spaceId) !== null;
    const scanner = isShared ? deps.getScannerForSpace(spaceId) : getScannerForAuth(deps, auth);
    const firewall = resolveSensitiveWriteFirewall(
      deps,
      auth,
      { id: spaceId, spaceKind: isShared ? "shared" : "personal" },
    );
    const scanRes = inspectSensitiveWritePayload({
      firewall,
      scanner,
      texts,
      sourceKind,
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

  const resolveNoteAndSpace = (c: Context<{ Variables: DaemonVariables }>, noteId: string, routeSpaceId?: string) => {
    const auth = c.get("auth");
    if (routeSpaceId) {
      const scope = resolveAuthorizedSpaceId(auth, routeSpaceId);
      if (!scope.ok) return { ok: false as const, res: c.json({ error: scope.error }, scope.status) };
      const space = deps.store.getSpace(routeSpaceId);
      if (!space) return { ok: false as const, res: c.json({ error: "SpaceNotFound" }, 404) };
      if (isSpaceCompartmentShredded(deps, space)) {
        return { ok: false as const, res: c.json({ error: `CompartmentShredded: compartment '${space.compartmentId}' was crypto-shredded` }, 410) };
      }
      try {
        const target = deps.noteStore.getNote(noteId, { spaceId: routeSpaceId });
        if (target && isCompartmentShreddedAnywhere(deps, target.compartmentId)) {
          return { ok: false as const, res: c.json({ error: `CompartmentShredded: compartment '${target.compartmentId}' was crypto-shredded` }, 410) };
        }
      } catch (err) {
        if (!(err instanceof NoteBoundaryError)) throw err;
      }
      markSharedSpaceResponse(c, deps, routeSpaceId);
      ensureMountedFsBaselineSnapshot(deps, space, auth);
      return { ok: true as const, spaceId: routeSpaceId };
    }
    const existing = deps.noteStore.getNote(noteId);
    if (!existing) return { ok: false as const, res: c.json({ error: "NoteNotFound" }, 404) };
    if (existing.spaceId === PERSONAL_KNOWLEDGE_SPACE_ID) {
      if (!isUnrestrictedHuman(auth)) {
        return { ok: false as const, res: c.json({ error: "SovereignGateDenied: personal notes require unrestricted human authority" }, 403) };
      }
      if (isCompartmentShreddedAnywhere(deps, existing.compartmentId)) {
        return { ok: false as const, res: c.json({ error: `CompartmentShredded: compartment '${existing.compartmentId}' was crypto-shredded` }, 410) };
      }
      return { ok: true as const, spaceId: existing.spaceId };
    }
    const scope = resolveAuthorizedSpaceId(auth, existing.spaceId);
    if (!scope.ok) return { ok: false as const, res: c.json({ error: scope.error }, scope.status) };
    const space = deps.store.getSpace(existing.spaceId);
    if (space && isSpaceCompartmentShredded(deps, space)) {
      return { ok: false as const, res: c.json({ error: `CompartmentShredded: compartment '${space.compartmentId}' was crypto-shredded` }, 410) };
    }
    markSharedSpaceResponse(c, deps, existing.spaceId);
    ensureMountedFsBaselineSnapshot(deps, space, auth);
    return { ok: true as const, spaceId: existing.spaceId };
  };

  app.post("/api/spaces/:spaceId/notes", async (c) => {
    const auth = c.get("auth");
    const spaceId = c.req.param("spaceId");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: compartment '${space.compartmentId}' was crypto-shredded` }, 410);
    }
    ensureMountedFsBaselineSnapshot(deps, space, c.get("auth"));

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

    const parsed = CreateNoteBodySchema.safeParse(rawRead.raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }

    const body = parsed.data;
    const scanRes = scanText(auth, space.id, "note.create", [
      body.title,
      body.markdown,
      ...(body.blocks?.flatMap((b) => [b.content, b.sourceRef]) ?? []),
      ...(body.tags ?? []),
    ]);
    if (!scanRes.clean) {
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }

    ensureMountedFsBaselineSnapshot(deps, space, auth);
    const actorMeta = deriveVerifiedRouteActor(auth);
    const { author, actorId } = actorMeta;
    try {
      const note = deps.noteStore.createNote({
        id: body.id,
        spaceId: space.id,
        compartmentId: space.compartmentId,
        title: body.title,
        author,
        actorId,
        blocks: body.blocks?.map((b) => ({
          id: b.id,
          kind: b.kind,
          headingLevel: b.headingLevel,
          content: b.content,
          sourceRef: b.sourceRef,
          author,
          actorId,
        })),
        markdown: body.markdown,
        tags: body.tags,
      });
      deps.store.emitEvent({
        type: "note.created",
        spaceId: space.id,
        entityId: note.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          title: note.title,
          revision: note.revision,
          blockCount: note.blocks.length,
          author,
          ...toPersistedActorPayload(actorMeta),
        },
      });
      if (author === "user") {
        deps.idleCognitionScheduler?.recordHumanNoteEdit(space.id, note.id, note.blocks.map((b) => b.id));
      }
      return c.json({ note }, 201);
    } catch (err) {
      return mapNoteError(c, err);
    }
  });

  app.get("/api/spaces/:spaceId/notes", (c) => {
    const spaceId = c.req.param("spaceId");
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: compartment '${space.compartmentId}' was crypto-shredded` }, 410);
    }
    ensureMountedFsBaselineSnapshot(deps, space, c.get("auth"));
    const notes = deps.noteStore.listNotes({
      spaceId,
      includeMounted: getSharedSpaceStrictCompartment(deps, spaceId) === null,
      excludedCompartmentIds: collectLiveMemoryExclusions(deps).excludedCompartmentIds,
    });
    return c.json({ notes });
  });

  const handleGetNote = (c: Context<{ Variables: DaemonVariables }>, routeSpaceId?: string) => {
    const noteId = c.req.param("noteId");
    if (!noteId) return c.json({ error: "NoteNotFound" }, 404);
    const resolved = resolveNoteAndSpace(c, noteId, routeSpaceId);
    if (!resolved.ok) return resolved.res;
    try {
      const note = deps.noteStore.getNote(noteId, { spaceId: resolved.spaceId });
      if (!note) return c.json({ error: "NoteNotFound" }, 404);
      return c.json({ note });
    } catch (err) {
      return mapNoteError(c, err);
    }
  };

  app.get("/api/spaces/:spaceId/notes/:noteId", (c) => handleGetNote(c, c.req.param("spaceId")));
  app.get("/api/notes/:noteId", (c) => handleGetNote(c));

  const handleEditNote = async (c: Context<{ Variables: DaemonVariables }>, routeSpaceId?: string) => {
    const auth = c.get("auth");
    const noteId = c.req.param("noteId");
    if (!noteId) return c.json({ error: "NoteNotFound" }, 404);
    const resolved = resolveNoteAndSpace(c, noteId, routeSpaceId);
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

    const parsed = EditNoteBodySchema.safeParse(rawRead.raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }

    const scanRes = scanText(auth, resolved.spaceId, "note.edit", [
      parsed.data.title,
      ...parsed.data.operations.flatMap((op) => [
        "content" in op ? op.content : undefined,
        "sourceRef" in op ? op.sourceRef : undefined,
      ]),
      ...(parsed.data.tags ?? []),
    ]);
    if (!scanRes.clean) {
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }

    const actorMeta = deriveVerifiedRouteActor(auth);
    const { author, actorId } = actorMeta;
    try {
      const priorNote = deps.noteStore.getNote(noteId, { spaceId: resolved.spaceId });
      const note = deps.noteStore.applyEdits(noteId, {
        baseRevision: parsed.data.baseRevision,
        author,
        actorId,
        spaceId: resolved.spaceId,
        title: parsed.data.title,
        tags: parsed.data.tags,
        operations: parsed.data.operations as NoteEditOp[],
      });
      const editedBlockIds = parsed.data.operations
        .map((op) => (op.op === "insert" ? op.id : op.blockId))
        .filter((id): id is string => typeof id === "string" && id.length > 0);
      if (priorNote) {
        const prevIds = new Set(priorNote.blocks.map((b) => b.id));
        for (const b of note.blocks) if (!prevIds.has(b.id) && !editedBlockIds.includes(b.id)) editedBlockIds.push(b.id);
      }
      emitMultiCanvasNoteUpdatedEvents(deps, {
        actorMeta,
        primarySpaceId: resolved.spaceId,
        note,
        updatedBlockIds: editedBlockIds,
        source: "note.edit",
        preserveStrictLegacyPayloadWhenNoCanvas: true,
      });
      if (priorNote && author === "user" && resolved.spaceId !== PERSONAL_KNOWLEDGE_SPACE_ID) {
        scheduleNoteOverrideFeedbackFromDiff(deps, { auth, spaceId: resolved.spaceId, priorNote, updatedNote: note });
      }
      if (author === "user") {
        deps.idleCognitionScheduler?.recordHumanNoteEdit(resolved.spaceId, note.id, editedBlockIds);
      }
      return c.json({ note });
    } catch (err) {
      return mapNoteError(c, err);
    }
  };

  app.post("/api/spaces/:spaceId/notes/:noteId/edits", (c) => handleEditNote(c, c.req.param("spaceId")));
  app.patch("/api/spaces/:spaceId/notes/:noteId", (c) => handleEditNote(c, c.req.param("spaceId")));
  app.post("/api/notes/:noteId/edits", (c) => handleEditNote(c));

  const handleExportMd = (c: Context<{ Variables: DaemonVariables }>, routeSpaceId?: string) => {
    const noteId = c.req.param("noteId");
    if (!noteId) return c.json({ error: "NoteNotFound" }, 404);
    const resolved = resolveNoteAndSpace(c, noteId, routeSpaceId);
    if (!resolved.ok) return resolved.res;
    const includeAnchors = c.req.query("includeAnchors") !== "false";
    try {
      const doc = deps.noteStore.getNote(noteId, { spaceId: resolved.spaceId });
      if (!doc) return c.json({ error: "NoteNotFound" }, 404);
      const rawMarkdown = deps.noteStore.exportMarkdown(noteId, { spaceId: resolved.spaceId, includeAnchors });
      const exportCheck = scanText(c.get("auth"), resolved.spaceId, "note.export_md", [rawMarkdown], "export");
      const markdown = exportCheck.clean ? rawMarkdown : exportCheck.scrubbedText;
      return c.json({ noteId: doc.id, spaceId: doc.spaceId, revision: doc.revision, includeAnchors, markdown });
    } catch (err) {
      return mapNoteError(c, err);
    }
  };

  app.get("/api/spaces/:spaceId/notes/:noteId/markdown", (c) => handleExportMd(c, c.req.param("spaceId")));
  app.get("/api/notes/:noteId/markdown", (c) => handleExportMd(c));

  const handleImportMd = async (c: Context<{ Variables: DaemonVariables }>, routeSpaceId?: string) => {
    const auth = c.get("auth");
    const noteId = c.req.param("noteId");
    if (!noteId) return c.json({ error: "NoteNotFound" }, 404);
    const resolved = resolveNoteAndSpace(c, noteId, routeSpaceId);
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

    const parsed = ImportMarkdownBodySchema.safeParse(rawRead.raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }

    const scanRes = scanText(auth, resolved.spaceId, "note.import_md", [
      parsed.data.title,
      parsed.data.markdown,
      ...(parsed.data.tags ?? []),
    ]);
    if (!scanRes.clean) {
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }

    const actorMeta = deriveVerifiedRouteActor(auth);
    const { author, actorId } = actorMeta;
    try {
      const priorNote = deps.noteStore.getNote(noteId, { spaceId: resolved.spaceId });
      const note = deps.noteStore.importMarkdownIntoNote(noteId, {
        baseRevision: parsed.data.baseRevision,
        markdown: parsed.data.markdown,
        author,
        actorId,
        spaceId: resolved.spaceId,
        title: parsed.data.title,
        tags: parsed.data.tags,
      });
      const prevById = new Map(priorNote?.blocks.map((b) => [b.id, b.contentHash]) ?? []);
      const nextIds = new Set(note.blocks.map((b) => b.id));
      const editedBlockIds = [
        ...note.blocks.filter((b) => prevById.get(b.id) !== b.contentHash).map((b) => b.id),
        ...(priorNote?.blocks.filter((b) => !nextIds.has(b.id)).map((b) => b.id) ?? []),
      ];
      emitMultiCanvasNoteUpdatedEvents(deps, {
        actorMeta,
        primarySpaceId: resolved.spaceId,
        note,
        updatedBlockIds: editedBlockIds,
        source: "note.import_md",
        preserveStrictLegacyPayloadWhenNoCanvas: true,
      });
      if (priorNote && author === "user" && resolved.spaceId !== PERSONAL_KNOWLEDGE_SPACE_ID) {
        scheduleNoteOverrideFeedbackFromDiff(deps, { auth, spaceId: resolved.spaceId, priorNote, updatedNote: note });
      }
      if (author === "user") {
        deps.idleCognitionScheduler?.recordHumanNoteEdit(resolved.spaceId, note.id, editedBlockIds);
      }
      return c.json({ note });
    } catch (err) {
      return mapNoteError(c, err);
    }
  };

  app.post("/api/spaces/:spaceId/notes/:noteId/import-markdown", (c) => handleImportMd(c, c.req.param("spaceId")));
  app.post("/api/notes/:noteId/import-markdown", (c) => handleImportMd(c));

  const handleListSections = (c: Context<{ Variables: DaemonVariables }>, routeSpaceId?: string) => {
    const noteId = c.req.param("noteId");
    if (!noteId) return c.json({ error: "NoteNotFound" }, 404);
    const resolved = resolveNoteAndSpace(c, noteId, routeSpaceId);
    if (!resolved.ok) return resolved.res;
    try {
      const sections = deps.noteStore.listSections(noteId, { spaceId: resolved.spaceId });
      return c.json({ noteId, spaceId: resolved.spaceId, sections });
    } catch (err) {
      return mapNoteError(c, err);
    }
  };

  const handleReadSection = (c: Context<{ Variables: DaemonVariables }>, routeSpaceId?: string) => {
    const noteId = c.req.param("noteId");
    const sectionId = c.req.param("sectionId");
    if (!noteId || !sectionId) return c.json({ error: "SectionNotFound" }, 404);
    const resolved = resolveNoteAndSpace(c, noteId, routeSpaceId);
    if (!resolved.ok) return resolved.res;
    const includeAnchors = c.req.query("includeAnchors") !== "false";
    try {
      const result = deps.noteStore.readSection(noteId, sectionId, { spaceId: resolved.spaceId, includeAnchors });
      if (!result) return c.json({ error: "SectionNotFound" }, 404);
      return c.json(result);
    } catch (err) {
      return mapNoteError(c, err);
    }
  };

  app.get("/api/spaces/:spaceId/notes/:noteId/sections", (c) => handleListSections(c, c.req.param("spaceId")));
  app.get("/api/spaces/:spaceId/notes/:noteId/sections/:sectionId", (c) => handleReadSection(c, c.req.param("spaceId")));
  app.get("/api/notes/:noteId/sections", (c) => handleListSections(c));
  app.get("/api/notes/:noteId/sections/:sectionId", (c) => handleReadSection(c));

  const handleDeleteNote = (c: Context<{ Variables: DaemonVariables }>, routeSpaceId?: string) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: deleting notes requires human authority" }, 403);
    }
    const noteId = c.req.param("noteId");
    if (!noteId) return c.json({ error: "NoteNotFound" }, 404);
    const resolved = resolveNoteAndSpace(c, noteId, routeSpaceId);
    if (!resolved.ok) return resolved.res;
    try {
      const deletedNote = deps.noteStore.deleteNote(noteId, resolved.spaceId);
      deps.memoryStore.deleteNoteEmbeddingsInTx([noteId]);
      const { deletedMarginNotes } = deps.marginNoteStore.deleteMarginNotesForNote(noteId, {
        spaceId: resolved.spaceId,
      });
      const actorMeta = deriveVerifiedRouteActor(auth);
      deps.store.emitEvent({
        type: "note.deleted",
        spaceId: resolved.spaceId,
        entityId: noteId,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          deletedBlocks: deletedNote.deletedBlocks,
          deletedMarginNotes,
          author: "user",
          ...toPersistedActorPayload(actorMeta),
        },
      });
      return c.json({
        deleted: true,
        noteId,
        spaceId: resolved.spaceId,
        deletedBlocks: deletedNote.deletedBlocks,
        deletedMarginNotes,
      });
    } catch (err) {
      return mapNoteError(c, err);
    }
  };

  const handleMoveNote = async (c: Context<{ Variables: DaemonVariables }>, routeSpaceId?: string) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) {
      return c.json({ error: "SovereignGateDenied: moving notes between spaces requires unrestricted human authority" }, 403);
    }
    const noteId = c.req.param("noteId");
    if (!noteId) return c.json({ error: "NoteNotFound", code: "note_not_found" }, 404);

    const rawRead = await readRawJsonBody(c.req.raw);
    if (!rawRead.ok) return c.json({ error: rawRead.error }, 400);
    const parsed = MoveNoteBodySchema.safeParse(rawRead.raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }
    const targetSpaceId = parsed.data.targetSpaceId.trim();
    if (targetSpaceId === PERSONAL_INBOX_SPACE_ID || targetSpaceId === PERSONAL_CHAT_SPACE_ALIAS) {
      return c.json({ error: "InvalidTargetSpace: cannot move notes into personal inbox" }, 400);
    }

    const existing = deps.noteStore.getNote(noteId);
    if (!existing) return c.json({ error: "NoteNotFound", code: "note_not_found" }, 404);
    if (isCompartmentShreddedAnywhere(deps, existing.compartmentId)) {
      return c.json({ error: `CompartmentShredded: compartment '${existing.compartmentId}' was crypto-shredded` }, 410);
    }

    const isPersonalAlias =
      routeSpaceId === undefined ||
      routeSpaceId === PERSONAL_CHAT_SPACE_ALIAS ||
      routeSpaceId === PERSONAL_INBOX_SPACE_ID;
    const sourceSpace = isPersonalAlias ? deps.store.getSpace(existing.spaceId) : deps.store.getSpace(routeSpaceId);
    if (!sourceSpace) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, sourceSpace)) {
      return c.json({ error: `CompartmentShredded: compartment '${sourceSpace.compartmentId}' was crypto-shredded` }, 410);
    }
    if (isPersonalAlias && sourceSpace.spaceKind !== "personal") {
      return c.json({ error: "NoteBoundaryViolation: personal alias can only move notes from personal spaces", code: "note_boundary_violation" }, 403);
    }
    if (!isPersonalAlias && existing.spaceId !== sourceSpace.id) {
      return c.json({ error: `Note '${noteId}' does not belong to space '${sourceSpace.id}'`, code: "note_boundary_violation" }, 403);
    }
    if (sourceSpace.lifecycleState !== "active" || sourceSpace.status !== "active") {
      return c.json({ error: `SpaceArchived: wake source space '${sourceSpace.id}' before moving notes` }, 409);
    }

    const targetSpace = deps.store.getSpace(targetSpaceId);
    if (!targetSpace) return c.json({ error: "TargetSpaceNotFound" }, 404);
    if (targetSpace.id === PERSONAL_INBOX_SPACE_ID || targetSpace.tags.includes(PERSONAL_INBOX_SYSTEM_TAG)) {
      return c.json({ error: "InvalidTargetSpace: cannot move notes into personal inbox" }, 400);
    }
    if (isSpaceCompartmentShredded(deps, targetSpace)) {
      return c.json({ error: `CompartmentShredded: compartment '${targetSpace.compartmentId}' was crypto-shredded` }, 410);
    }
    if (targetSpace.lifecycleState !== "active" || targetSpace.status !== "active") {
      return c.json({ error: `SpaceArchived: wake target space '${targetSpace.id}' before moving notes` }, 409);
    }

    if (targetSpace.spaceKind === "shared") {
      markSharedSpaceResponse(c, deps, targetSpace.id);
      const scanRes = scanText(auth, targetSpace.id, "note.move", [
        existing.title,
        ...existing.tags,
        ...existing.blocks.flatMap((b) => [b.content, b.attribution.sourceRef]),
      ]);
      if (!scanRes.clean || scanRes.action !== "allow") {
        return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
      }
    }

    deps.kekManager?.ensureCompartmentKek(deps.kernel, targetSpace.compartmentId);
    if (targetSpace.id === sourceSpace.id) {
      return c.json({
        note: existing,
        sourceSpaceId: sourceSpace.id,
        targetSpaceId: targetSpace.id,
        targetSpaceName: targetSpace.name,
      });
    }

    const actorMeta = deriveVerifiedRouteActor(auth);
    try {
      const moved = deps.noteStore.moveNoteToSpace(noteId, {
        expectedSourceSpaceId: sourceSpace.id,
        targetSpaceId: targetSpace.id,
        targetCompartmentId: targetSpace.compartmentId,
        targetIsSharedSpace: targetSpace.spaceKind === "shared",
        author: actorMeta.author,
        actorId: actorMeta.actorId,
      });
      deps.memoryStore.deleteNoteEmbeddingsInTx([noteId]);
      const { deletedMarginNotes } = deps.marginNoteStore.deleteMarginNotesForNote(noteId, {
        spaceId: sourceSpace.id,
      });
      const authorityEpoch = deps.kernel.getAuthorityEpoch();
      deps.store.emitEvent({
        type: "note.deleted",
        spaceId: sourceSpace.id,
        entityId: noteId,
        authorityEpoch,
        payload: {
          movedToSpaceId: targetSpace.id,
          deletedBlocks: moved.note.blocks.length,
          deletedMarginNotes,
          author: actorMeta.author,
          ...toPersistedActorPayload(actorMeta),
        },
      });
      deps.store.emitEvent({
        type: "note.created",
        spaceId: targetSpace.id,
        entityId: moved.note.id,
        authorityEpoch,
        payload: {
          title: moved.note.title,
          revision: moved.note.revision,
          blockCount: moved.note.blocks.length,
          movedFromSpaceId: sourceSpace.id,
          author: actorMeta.author,
          ...toPersistedActorPayload(actorMeta),
        },
      });
      return c.json({
        note: moved.note,
        sourceSpaceId: sourceSpace.id,
        targetSpaceId: targetSpace.id,
        targetSpaceName: targetSpace.name,
      });
    } catch (err) {
      return mapNoteError(c, err);
    }
  };

  app.post("/api/spaces/:spaceId/notes/:noteId/move", (c) => handleMoveNote(c, c.req.param("spaceId")));
  app.post("/api/notes/:noteId/move", (c) => handleMoveNote(c));

  app.delete("/api/spaces/:spaceId/notes/:noteId", (c) => handleDeleteNote(c, c.req.param("spaceId")));
  app.delete("/api/notes/:noteId", (c) => handleDeleteNote(c));
}
