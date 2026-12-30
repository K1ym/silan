import type { Context, Hono } from "hono";
import {
  ApplyCanvasPatchHttpBodySchema,
  CreateCanvasHttpBodySchema,
  EvaluateSurfaceBindingBodySchema,
  ImportJsonCanvasHttpBodySchema,
  JsonCanvas10FileSchema,
  PreviewSurfaceRuleEvolutionBodySchema,
  ResolveSurfaceRuleEvolutionBodySchema,
  SavePersonalAppRecordBodySchema,
  SurfaceSpecV1Schema,
  surfaceSpecToCleanMarkdown,
  type CanvasDocument,
  type Space,
} from "../../../../packages/contracts/src/index.ts";
import {
  HumanBlockProtectedError,
  NoteBlockNotFoundError,
  NoteBoundaryError,
  NoteNotFoundError,
  NoteValidationError,
  RevisionConflictError,
} from "../../../../packages/notes/src/index.ts";
import { isCompartmentShreddedAnywhere, isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { collectLiveMemoryExclusions } from "../runtime/bot-turn.ts";
import { getScannerForAuth } from "../runtime/tools.ts";
import {
  inspectSensitiveWritePayload,
  resolveSensitiveWriteFirewall,
} from "../security/sensitive-write-guard.ts";
import {
  enforceSharedSpacePolicy,
  getSharedSpaceStrictCompartment,
  markSharedSpaceResponse,
  redactNoteSpacePayload,
} from "../security/shared-space-policy.ts";
import { ensureMountedFsBaselineSnapshot } from "../services/space-activity-fs-sync.ts";
import { resolveCognitionQueries } from "../stores/cognition-queries.ts";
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
  readRawJsonBody,
  resolveAuthorizedSpaceId,
} from "./helpers.ts";
import { deriveVerifiedRouteActor, toPersistedActorPayload } from "./notes.ts";

type CanvasRouteDeps = Pick<RouteStorageCoreDeps, "kernel" | "store"> &
  Partial<Pick<RouteStorageCoreDeps, "dataDir" | "envelopeStore" | "nowMs">> &
  Pick<AuthSecurityDeps, "scanner" | "getScannerForSpace" | "redactor" | "getRedactorForSpace"> &
  Partial<Pick<AuthSecurityDeps, "kekManager" | "leakFirewall" | "getLeakFirewallForAuth" | "getLeakFirewallForSpace">> &
  Partial<Pick<SpaceConversationDeps, "sharedSpaces">> &
  Pick<RouteMemoryWikiDeps, "memoryStore" | "cognitionQueries" | "idleCognitionScheduler"> &
  Pick<RouteNotesDeps, "noteStore">;

const FORBIDDEN_ENVELOPE_AUTHOR_FIELDS = new Set([
  "author",
  "actorId",
  "attribution",
  "nodeRevision",
  "edgeRevision",
]);

function hasForbiddenEnvelopeKey(obj: unknown): string | null {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  for (const key of Object.keys(obj as Record<string, unknown>)) {
    if (FORBIDDEN_ENVELOPE_AUTHOR_FIELDS.has(key)) return key;
  }
  return null;
}

/**
 * Inspects canvas/node/edge envelopes for client-supplied authorship or revision forgery
 * without falsely flagging legitimate user table columns (e.g. `"author"`) inside `silan.surfaceSpec`.
 */
function findForgedCanvasAuthorship(raw: unknown): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const topHit = hasForbiddenEnvelopeKey(rec);
  if (topHit) return topHit;

  const inspectItem = (item: unknown): string | null => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const itemRec = item as Record<string, unknown>;
    const directHit = hasForbiddenEnvelopeKey(itemRec);
    if (directHit) return directHit;
    if (itemRec.silan && typeof itemRec.silan === "object" && !Array.isArray(itemRec.silan)) {
      const silanHit = hasForbiddenEnvelopeKey(itemRec.silan);
      if (silanHit) return `silan.${silanHit}`;
    }
    return null;
  };

  if (Array.isArray(rec.nodes)) {
    for (const node of rec.nodes) {
      const hit = inspectItem(node);
      if (hit) return hit;
    }
  }
  if (Array.isArray(rec.edges)) {
    for (const edge of rec.edges) {
      const hit = inspectItem(edge);
      if (hit) return hit;
    }
  }
  if (Array.isArray(rec.operations)) {
    for (const op of rec.operations) {
      if (!op || typeof op !== "object" || Array.isArray(op)) continue;
      const opRec = op as Record<string, unknown>;
      const opHit = hasForbiddenEnvelopeKey(opRec);
      if (opHit) return opHit;
      const nodeHit = inspectItem(opRec.node);
      if (nodeHit) return nodeHit;
      const edgeHit = inspectItem(opRec.edge);
      if (edgeHit) return edgeHit;
    }
  }
  return null;
}

function collectStringsForSecretScan(value: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 16 || value === null || value === undefined) return out;
  if (typeof value === "string") {
    if (value.length > 0) out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStringsForSecretScan(item, out, depth + 1);
    return out;
  }
  if (typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k.length > 0) out.push(k);
      collectStringsForSecretScan(v, out, depth + 1);
    }
  }
  return out;
}

function sanitizeExportFilename(title: string, fallbackId: string): string {
  const cleaned = title
    .replace(/[^\w\s.-]+/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 64);
  return cleaned.length > 0 ? cleaned : fallbackId.replace(/[^A-Za-z0-9._-]/g, "_");
}

function mapCanvasError(c: Context<{ Variables: DaemonVariables }>, err: unknown) {
  if (err instanceof RevisionConflictError) {
    return c.json(
      {
        error: err.message,
        code: "revision_conflict",
        canvasId: err.noteId,
        expectedRevision: err.expectedRevision,
        currentRevision: err.actualRevision,
        actualRevision: err.actualRevision,
        conflictingIds: err.conflicts.map((item) => item.blockId),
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
        canvasId: err.noteId,
        itemId: err.blockId,
        attemptedBy: err.attemptedBy,
        currentRevision: err.actualRevision,
        conflicts: err.conflicts,
      },
      403,
    );
  }
  if (err instanceof NoteBlockNotFoundError) {
    return c.json({ error: err.message, code: "note_block_not_found" }, 404);
  }
  if (err instanceof NoteNotFoundError) {
    return c.json({ error: err.message, code: "canvas_not_found" }, 404);
  }
  if (err instanceof NoteBoundaryError) {
    return c.json({ error: err.message, code: "canvas_boundary_violation" }, 403);
  }
  if (err instanceof NoteValidationError) {
    return c.json({ error: err.message, code: "canvas_validation_error" }, 400);
  }
  return c.json({ error: err instanceof Error ? err.message : "CanvasOperationFailed" }, 400);
}

interface ResolvedRefNoteSummary {
  id: string;
  spaceId: string;
  title: string;
  revision: number;
  blockCount: number;
  tags: string[];
  updatedAtMs: number;
}

/**
 * Resolves visible note summaries for canvas `refNoteId`s:
 * - In Mode A Shared Spaces (`strictCompartmentId !== null`): resolves strictly same-space, same-compartment notes only.
 * - In Personal Spaces (`strictCompartmentId === null`): resolves same-space and mounted `personal_mountable` notes
 *   via `noteStore.getNote(..., { spaceId })` (rejecting unmounted cross-space notes via `NoteBoundaryError`).
 * Shredded / `ShredPending` compartments are never resolved.
 */
function resolveSameSpaceRefNotes(
  deps: CanvasRouteDeps,
  space: Space,
  canvas: CanvasDocument,
  strictCompartmentId: string | null,
): Record<string, ResolvedRefNoteSummary> {
  const refIds = new Set<string>();
  for (const node of canvas.nodes) {
    const rid = node.silan?.refNoteId;
    if (rid) refIds.add(rid);
  }
  const refNotes: Record<string, ResolvedRefNoteSummary> = Object.create(null) as Record<string, ResolvedRefNoteSummary>;
  for (const noteId of refIds) {
    try {
      const note = deps.noteStore.getNote(noteId, { spaceId: space.id });
      if (!note) continue;
      if (strictCompartmentId !== null) {
        if (note.spaceId !== space.id || note.compartmentId !== strictCompartmentId) continue;
      }
      if (isCompartmentShreddedAnywhere(deps, note.compartmentId)) continue;
      refNotes[note.id] = {
        id: note.id,
        spaceId: note.spaceId,
        title: note.title,
        revision: note.revision,
        blockCount: note.blocks.length,
        tags: note.tags,
        updatedAtMs: note.updatedAtMs,
      };
    } catch (err) {
      if (!(err instanceof NoteBoundaryError)) throw err;
    }
  }
  return refNotes;
}

/**
 * Registers zero-SQL Infinite Canvas (JSON Canvas 1.0) & declarative `SurfaceSpecV1` validation HTTP routes.
 */
export function registerCanvasRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: CanvasRouteDeps,
): void {
  const resolveActiveSpace = (
    c: Context<{ Variables: DaemonVariables }>,
    spaceId: string,
  ): { ok: true; space: Space; strictCompartmentId: string | null } | { ok: false; res: Response } => {
    const auth = c.get("auth");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return { ok: false, res: c.json({ error: scope.error }, scope.status) };
    const space = deps.store.getSpace(spaceId);
    if (!space) return { ok: false, res: c.json({ error: "SpaceNotFound" }, 404) };
    if (isIsolatedCompartmentId(space.compartmentId)) {
      return { ok: false, res: c.json({ error: "IsolatedCompartmentDenied" }, 403) };
    }
    if (isSpaceCompartmentShredded(deps, space)) {
      return {
        ok: false,
        res: c.json({ error: `CompartmentShredded: compartment '${space.compartmentId}' was crypto-shredded` }, 410),
      };
    }
    if (space.spaceKind === "shared" && deps.sharedSpaces?.getSharedSpace(space.id)?.status === "tombstoned") {
      return {
        ok: false,
        res: c.json(
          {
            error: `ShareWithdrawn: incremental sync and shared access are blocked for '${space.id}' after share withdrawal`,
            code: "share_withdrawn",
            shareWithdrawn: true,
          },
          409,
        ),
      };
    }
    if (space.lifecycleState === "archived" || space.status === "dropped") {
      return {
        ok: false,
        res: c.json({ error: `SpaceArchived: wake space '${space.id}' first` }, 409),
      };
    }
    const strictCompartmentId = getSharedSpaceStrictCompartment(deps, space.id);
    markSharedSpaceResponse(c, deps, space.id);
    ensureMountedFsBaselineSnapshot(deps, space, auth);
    return { ok: true, space, strictCompartmentId };
  };

  const scanPayload = (auth: DaemonAuthContext, spaceId: string, source: string, payload: unknown) => {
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
      texts: collectStringsForSecretScan(payload),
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

  app.get("/api/spaces/:spaceId/canvases", (c) => {
    const resolved = resolveActiveSpace(c, c.req.param("spaceId"));
    if (!resolved.ok) return resolved.res;
    const { space, strictCompartmentId } = resolved;
    const excludedCompartmentIds = collectLiveMemoryExclusions(deps).excludedCompartmentIds;
    const compartmentId = strictCompartmentId ?? space.compartmentId;

    const rawQuery = c.req.query("q")?.trim();
    if (rawQuery !== undefined && rawQuery.length > 0) {
      if (rawQuery.length > 200) {
        return c.json({ error: "QueryTooLong: max 200 chars" }, 400);
      }
      const rawLimit = c.req.query("limit");
      const parsedLimit = rawLimit !== undefined ? Number(rawLimit) : 20;
      const limit = Number.isFinite(parsedLimit) ? Math.min(100, Math.max(1, Math.floor(parsedLimit))) : 20;
      const hits = deps.noteStore.searchCanvases({
        query: rawQuery,
        spaceId: space.id,
        compartmentId,
        excludedCompartmentIds,
        limit,
      });
      const summaryById = new Map(
        deps.noteStore
          .listCanvases({ spaceId: space.id, compartmentId, excludedCompartmentIds })
          .map((s) => [s.id, s]),
      );
      const seenCanvasIds = new Set<string>();
      const canvases = [];
      for (const hit of hits) {
        if (seenCanvasIds.has(hit.canvasId)) continue;
        seenCanvasIds.add(hit.canvasId);
        const summary = summaryById.get(hit.canvasId);
        if (summary) canvases.push(summary);
      }
      return c.json({ query: rawQuery, canvases, hits });
    }

    const canvases = deps.noteStore.listCanvases({
      spaceId: space.id,
      compartmentId,
      excludedCompartmentIds,
    });
    return c.json({ canvases });
  });

  app.post("/api/spaces/:spaceId/canvases", async (c) => {
    const auth = c.get("auth");
    const resolved = resolveActiveSpace(c, c.req.param("spaceId"));
    if (!resolved.ok) return resolved.res;
    const { space, strictCompartmentId } = resolved;

    const rawRead = await readRawJsonBody(c.req.raw);
    if (!rawRead.ok) return c.json({ error: rawRead.error }, 400);
    const forged = findForgedCanvasAuthorship(rawRead.raw);
    if (forged) {
      return c.json(
        {
          error: `SovereignGateDenied: client-supplied '${forged}' is forbidden; canvas authorship is derived strictly from server auth context`,
        },
        403,
      );
    }

    const parsed = CreateCanvasHttpBodySchema.safeParse(rawRead.raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }

    const scanRes = scanPayload(auth, space.id, "canvas.create", parsed.data);
    if (!scanRes.clean) {
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }

    const actorMeta = deriveVerifiedRouteActor(auth);
    const { author, actorId } = actorMeta;
    try {
      const canvas = deps.noteStore.createCanvas({
        id: parsed.data.id,
        spaceId: space.id,
        compartmentId: space.compartmentId,
        title: parsed.data.title,
        kind: parsed.data.kind,
        tags: parsed.data.tags,
        nodes: parsed.data.nodes,
        edges: parsed.data.edges,
        author,
        actorId,
        strictCompartmentId,
        excludedCompartmentIds: collectLiveMemoryExclusions(deps).excludedCompartmentIds,
      });
      deps.store.emitEvent({
        type: "canvas.created",
        spaceId: space.id,
        entityId: canvas.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          title: canvas.title,
          kind: canvas.kind,
          revision: canvas.revision,
          nodeCount: canvas.nodes.length,
          edgeCount: canvas.edges.length,
          author,
          ...toPersistedActorPayload(actorMeta),
          source: "canvas.create",
        },
      });
      if (auth.isHuman) deps.idleCognitionScheduler?.recordForegroundActivity();
      return c.json({ canvas }, 201);
    } catch (err) {
      return mapCanvasError(c, err);
    }
  });

  // Register static `/import` BEFORE parameterized `/:canvasId`.
  app.post("/api/spaces/:spaceId/canvases/import", async (c) => {
    const auth = c.get("auth");
    const resolved = resolveActiveSpace(c, c.req.param("spaceId"));
    if (!resolved.ok) return resolved.res;
    const { space, strictCompartmentId } = resolved;

    const rawRead = await readRawJsonBody(c.req.raw);
    if (!rawRead.ok) return c.json({ error: rawRead.error }, 400);

    const rawObj =
      rawRead.raw && typeof rawRead.raw === "object" && !Array.isArray(rawRead.raw)
        ? (rawRead.raw as Record<string, unknown>)
        : null;
    if (!rawObj) return c.json({ error: "ValidationError: expected JSON object body" }, 400);

    let importPayload: {
      id?: string;
      title?: string;
      kind?: "freeform" | "mindmap" | "evidence_board" | "comparison";
      tags?: string[];
      canvas: unknown;
    };

    if ("canvas" in rawObj) {
      const parsed = ImportJsonCanvasHttpBodySchema.safeParse(rawObj);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        return c.json(
          { error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` },
          400,
        );
      }
      importPayload = parsed.data;
    } else {
      const parsed = JsonCanvas10FileSchema.safeParse(rawObj);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        return c.json(
          { error: `ValidationError: ${issue?.path.join(".") || "canvas"} ${issue?.message ?? "invalid"}` },
          400,
        );
      }
      importPayload = { canvas: parsed.data };
    }

    const scanRes = scanPayload(auth, space.id, "canvas.import", importPayload);
    if (!scanRes.clean) {
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }

    const actorMeta = deriveVerifiedRouteActor(auth);
    const { author, actorId } = actorMeta;
    try {
      const canvas = deps.noteStore.importJsonCanvas10({
        id: importPayload.id,
        spaceId: space.id,
        compartmentId: space.compartmentId,
        title: importPayload.title,
        kind: importPayload.kind,
        tags: importPayload.tags,
        canvas: importPayload.canvas,
        author,
        actorId,
        strictCompartmentId,
        excludedCompartmentIds: collectLiveMemoryExclusions(deps).excludedCompartmentIds,
      });
      deps.store.emitEvent({
        type: "canvas.created",
        spaceId: space.id,
        entityId: canvas.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          title: canvas.title,
          kind: canvas.kind,
          revision: canvas.revision,
          nodeCount: canvas.nodes.length,
          edgeCount: canvas.edges.length,
          author,
          ...toPersistedActorPayload(actorMeta),
          source: "canvas.import",
        },
      });
      if (auth.isHuman) deps.idleCognitionScheduler?.recordForegroundActivity();
      return c.json({ canvas }, 201);
    } catch (err) {
      return mapCanvasError(c, err);
    }
  });

  app.get("/api/spaces/:spaceId/canvases/:canvasId/export.canvas", (c) => {
    const resolved = resolveActiveSpace(c, c.req.param("spaceId"));
    if (!resolved.ok) return resolved.res;
    const { space } = resolved;
    const canvasId = c.req.param("canvasId");
    try {
      const doc = deps.noteStore.getCanvas(canvasId, { spaceId: space.id });
      if (!doc) return c.json({ error: "CanvasNotFound", code: "canvas_not_found" }, 404);
      const exported = deps.noteStore.exportJsonCanvas10(canvasId, { spaceId: space.id });
      const fileName = sanitizeExportFilename(doc.title, doc.id);
      return new Response(JSON.stringify(exported, null, 2), {
        status: 200,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "content-disposition": `attachment; filename="${fileName}.canvas"`,
        },
      });
    } catch (err) {
      return mapCanvasError(c, err);
    }
  });

  app.get("/api/spaces/:spaceId/canvases/:canvasId", (c) => {
    const resolved = resolveActiveSpace(c, c.req.param("spaceId"));
    if (!resolved.ok) return resolved.res;
    const { space, strictCompartmentId } = resolved;
    const canvasId = c.req.param("canvasId");
    const includeTransclusions = c.req.query("includeTransclusions") !== "false";
    try {
      const canvas = deps.noteStore.getCanvas(canvasId, { spaceId: space.id });
      if (!canvas) return c.json({ error: "CanvasNotFound", code: "canvas_not_found" }, 404);
      const refNotes = resolveSameSpaceRefNotes(deps, space, canvas, strictCompartmentId);
      if (!includeTransclusions) {
        return c.json({ canvas, refNotes });
      }
      const rawTransclusions = deps.noteStore.resolveCanvasBlockTransclusions({
        spaceId: space.id,
        strictCompartmentId,
        excludedCompartmentIds: collectLiveMemoryExclusions(deps).excludedCompartmentIds,
        canvas,
      });
      const transclusions = redactNoteSpacePayload(
        deps,
        { spaceId: space.id, isSharedSpace: strictCompartmentId !== null },
        rawTransclusions,
      );
      return c.json({ canvas, refNotes, transclusions });
    } catch (err) {
      return mapCanvasError(c, err);
    }
  });

  app.patch("/api/spaces/:spaceId/canvases/:canvasId", async (c) => {
    const auth = c.get("auth");
    const resolved = resolveActiveSpace(c, c.req.param("spaceId"));
    if (!resolved.ok) return resolved.res;
    const { space, strictCompartmentId } = resolved;
    const canvasId = c.req.param("canvasId");

    const rawRead = await readRawJsonBody(c.req.raw);
    if (!rawRead.ok) return c.json({ error: rawRead.error }, 400);
    const forged = findForgedCanvasAuthorship(rawRead.raw);
    if (forged) {
      return c.json(
        {
          error: `SovereignGateDenied: client-supplied '${forged}' is forbidden; canvas authorship is derived strictly from server auth context`,
        },
        403,
      );
    }

    const parsed = ApplyCanvasPatchHttpBodySchema.safeParse(rawRead.raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }

    const scanRes = scanPayload(auth, space.id, "canvas.patch", parsed.data);
    if (!scanRes.clean) {
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }

    const actorMeta = deriveVerifiedRouteActor(auth);
    const { author, actorId } = actorMeta;
    try {
      const { canvas, rebased } = deps.noteStore.applyCanvasPatch(canvasId, {
        baseRevision: parsed.data.baseRevision,
        operations: parsed.data.operations,
        author,
        actorId,
        spaceId: space.id,
        strictCompartmentId,
        excludedCompartmentIds: collectLiveMemoryExclusions(deps).excludedCompartmentIds,
      });
      deps.store.emitEvent({
        type: "canvas.updated",
        spaceId: space.id,
        entityId: canvas.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          title: canvas.title,
          kind: canvas.kind,
          revision: canvas.revision,
          nodeCount: canvas.nodes.length,
          edgeCount: canvas.edges.length,
          opCount: parsed.data.operations.length,
          rebased,
          author,
          ...toPersistedActorPayload(actorMeta),
          source: "canvas.patch",
        },
      });
      if (auth.isHuman) deps.idleCognitionScheduler?.recordForegroundActivity();
      return c.json({ canvas, rebased });
    } catch (err) {
      return mapCanvasError(c, err);
    }
  });

  app.delete("/api/spaces/:spaceId/canvases/:canvasId", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: deleting canvases requires human authority" }, 403);
    }
    const resolved = resolveActiveSpace(c, c.req.param("spaceId"));
    if (!resolved.ok) return resolved.res;
    const { space } = resolved;
    const canvasId = c.req.param("canvasId");
    try {
      const deleted = deps.noteStore.deleteCanvas(canvasId, space.id);
      const actorMeta = deriveVerifiedRouteActor(auth);
      deps.store.emitEvent({
        type: "canvas.deleted",
        spaceId: space.id,
        entityId: canvasId,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { author: "user", ...toPersistedActorPayload(actorMeta), deleted: true },
      });
      deps.idleCognitionScheduler?.recordForegroundActivity();
      return c.json(deleted);
    } catch (err) {
      return mapCanvasError(c, err);
    }
  });

  app.get("/api/spaces/:spaceId/canvases/:canvasId/nodes/:nodeId/records", (c) => {
    const resolved = resolveActiveSpace(c, c.req.param("spaceId"));
    if (!resolved.ok) return resolved.res;
    const { space } = resolved;
    const canvasId = c.req.param("canvasId");
    const nodeId = c.req.param("nodeId");
    try {
      const layers = deps.noteStore.getPersonalAppLayers(canvasId, nodeId, { spaceId: space.id });
      return c.json({
        layers,
        records: layers.historicalRecordsLayer.records,
        ruleVersion: layers.ruleLayer.ruleVersion,
        manualOverrides: layers.humanOverrideLayer.manualOverrides,
      });
    } catch (err) {
      return mapCanvasError(c, err);
    }
  });

  app.post("/api/spaces/:spaceId/canvases/:canvasId/nodes/:nodeId/records", async (c) => {
    const auth = c.get("auth");
    const resolved = resolveActiveSpace(c, c.req.param("spaceId"));
    if (!resolved.ok) return resolved.res;
    const { space } = resolved;
    const canvasId = c.req.param("canvasId");
    const nodeId = c.req.param("nodeId");

    const rawRead = await readRawJsonBody(c.req.raw);
    if (!rawRead.ok) return c.json({ error: rawRead.error }, 400);
    const forged = hasForbiddenEnvelopeKey(rawRead.raw);
    if (forged) {
      return c.json(
        { error: `SovereignGateDenied: client-supplied '${forged}' is forbidden; authorship is server-derived` },
        403,
      );
    }

    const parsed = SavePersonalAppRecordBodySchema.safeParse(rawRead.raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }
    const scanRes = scanPayload(auth, space.id, "surface.record.save", parsed.data);
    if (!scanRes.clean) {
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }
    const actorMeta = deriveVerifiedRouteActor(auth);
    const { author, actorId } = actorMeta;
    try {
      const record = deps.noteStore.savePersonalAppRecord({
        ...parsed.data,
        canvasId,
        nodeId,
        spaceId: space.id,
        actorId,
        isHuman: auth.isHuman === true,
      });
      deps.store.emitEvent({
        type: "surface.record_saved",
        spaceId: space.id,
        entityId: canvasId,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          canvasId,
          nodeId,
          recordId: record.recordId,
          label: record.label,
          author,
          ...toPersistedActorPayload(actorMeta),
        },
      });
      if (auth.isHuman) deps.idleCognitionScheduler?.recordForegroundActivity();
      return c.json({ record }, 201);
    } catch (err) {
      return mapCanvasError(c, err);
    }
  });

  app.post("/api/spaces/:spaceId/canvases/:canvasId/nodes/:nodeId/evolve-rules/preview", async (c) => {
    const auth = c.get("auth");
    const resolved = resolveActiveSpace(c, c.req.param("spaceId"));
    if (!resolved.ok) return resolved.res;
    const { space } = resolved;
    const canvasId = c.req.param("canvasId");
    const nodeId = c.req.param("nodeId");

    const rawRead = await readRawJsonBody(c.req.raw);
    if (!rawRead.ok) return c.json({ error: rawRead.error }, 400);
    const parsed = PreviewSurfaceRuleEvolutionBodySchema.safeParse(rawRead.raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }
    const scanRes = scanPayload(auth, space.id, "surface.evolve.preview", parsed.data);
    if (!scanRes.clean) {
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }
    try {
      const preview = deps.noteStore.previewRuleEvolutionProposal({
        canvasId,
        nodeId,
        spaceId: space.id,
        proposal: parsed.data.proposal,
        activeInputValues: parsed.data.activeInputValues,
      });
      return c.json({ preview });
    } catch (err) {
      return mapCanvasError(c, err);
    }
  });

  app.post("/api/spaces/:spaceId/canvases/:canvasId/nodes/:nodeId/evolve-rules/resolve", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json(
        { error: "SovereignGateDenied: resolving surface rule evolution requires explicit human authority" },
        403,
      );
    }
    const resolved = resolveActiveSpace(c, c.req.param("spaceId"));
    if (!resolved.ok) return resolved.res;
    const { space } = resolved;
    const canvasId = c.req.param("canvasId");
    const nodeId = c.req.param("nodeId");

    const rawRead = await readRawJsonBody(c.req.raw);
    if (!rawRead.ok) return c.json({ error: rawRead.error }, 400);
    const forged = hasForbiddenEnvelopeKey(rawRead.raw);
    if (forged) {
      return c.json(
        { error: `SovereignGateDenied: client-supplied '${forged}' is forbidden; rule evolution authorship is server-derived` },
        403,
      );
    }
    const parsed = ResolveSurfaceRuleEvolutionBodySchema.safeParse(rawRead.raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }
    const scanRes = scanPayload(auth, space.id, "surface.evolve.resolve", parsed.data);
    if (!scanRes.clean) {
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }
    const actorMeta = deriveVerifiedRouteActor(auth);
    const { actorId } = actorMeta;
    try {
      const result = deps.noteStore.resolveRuleEvolutionProposal({
        canvasId,
        nodeId,
        spaceId: space.id,
        decision: parsed.data.decision,
        proposal: parsed.data.proposal,
        applyToActiveRecord: parsed.data.applyToActiveRecord,
        activeRecordLabel: parsed.data.activeRecordLabel,
        activeInputValues: parsed.data.activeInputValues,
        baseRevision: parsed.data.baseRevision,
        actorId,
        isHuman: true,
      });
      deps.store.emitEvent({
        type: "surface.rules_resolved",
        spaceId: space.id,
        entityId: canvasId,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          canvasId,
          nodeId,
          decision: parsed.data.decision,
          ruleVersion: result.ruleVersion,
          revision: result.canvasRevision,
          author: "user",
          ...toPersistedActorPayload(actorMeta),
        },
      });
      deps.idleCognitionScheduler?.recordForegroundActivity();
      return c.json({ result });
    } catch (err) {
      return mapCanvasError(c, err);
    }
  });

  app.post("/api/spaces/:spaceId/surfaces/evaluate-binding", async (c) => {
    const resolved = resolveActiveSpace(c, c.req.param("spaceId"));
    if (!resolved.ok) return resolved.res;
    const { space, strictCompartmentId } = resolved;

    const rawRead = await readRawJsonBody(c.req.raw);
    if (!rawRead.ok) return c.json({ error: rawRead.error }, 400);
    const parsed = EvaluateSurfaceBindingBodySchema.safeParse(rawRead.raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "binding"} ${issue?.message ?? "invalid"}` }, 400);
    }
    if (parsed.data.binding.spaceId !== undefined && parsed.data.binding.spaceId !== space.id) {
      return c.json(
        {
          error: `SurfaceBindingBoundaryViolation: binding targets space '${parsed.data.binding.spaceId}', not '${space.id}'`,
          code: "canvas_boundary_violation",
        },
        403,
      );
    }
    const auth = c.get("auth");
    const exclusions = collectLiveMemoryExclusions(deps);
    const excludedCompartmentIds = exclusions.excludedCompartmentIds;
    const archivedBotIds = deps.store.bots
      .listBots({ includeArchived: true })
      .filter((b) => b.lifecycleState === "archived")
      .map((b) => b.id);
    const excludedBotIds = [...new Set([...(exclusions.excludedBotIds ?? []), ...archivedBotIds])];
    const nowMs = deps.nowMs?.() ?? Date.now();
    try {
      const evaluation = deps.noteStore.evaluateReadOnlySurfaceBinding({
        binding: parsed.data.binding,
        targetSpaceId: space.id,
        strictCompartmentId,
        excludedCompartmentIds,
        nowMs,
        resolveSpaceMemorySummary: (targetId, maxItems) => {
          const memCtx = enforceSharedSpacePolicy(deps, {
            actorId: deriveVerifiedRouteActor(auth).actorId,
            spaceId: targetId,
            conversationId: null,
            botId: null,
            allowCrossSpace: false,
            includeArchived: false,
            excludedCompartmentIds,
            excludedBotIds,
            ...(strictCompartmentId ? { strictCompartmentId } : {}),
          });
          const page = resolveCognitionQueries(deps).listVisibleMemoriesPaginated(memCtx, nowMs, {
            scopes: ["space"],
            includeArchived: false,
            limit: Math.min(200, Math.max(1, maxItems)),
            offset: 0,
          });
          return page.entries.map((entry) => ({
            id: entry.id,
            title: entry.title,
            summary: (entry.content || entry.evidenceQuote || entry.title).slice(0, 1000),
            updatedAtMs: entry.recordedAtMs,
            layer: entry.layer,
            scope: entry.scope,
            provenance: entry.provenance,
            confidence: entry.confidence,
            pinned: entry.pinned,
            recordedAtMs: entry.recordedAtMs,
          }));
        },
      });
      return c.json({ evaluation });
    } catch (err) {
      return mapCanvasError(c, err);
    }
  });

  app.post("/api/surfaces/validate", async (c) => {
    const rawRead = await readRawJsonBody(c.req.raw);
    if (!rawRead.ok) {
      return c.json({ valid: false, error: rawRead.error, issues: [] }, 400);
    }
    const parsed = SurfaceSpecV1Schema.safeParse(rawRead.raw);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      return c.json(
        {
          valid: false,
          error: `ValidationError: ${first?.path.join(".") || "spec"} ${first?.message ?? "invalid"}`,
          issues: parsed.error.issues.map((i) => ({
            path: i.path.join("."),
            code: i.code,
            message: i.message,
          })),
        },
        400,
      );
    }
    const markdown = surfaceSpecToCleanMarkdown(parsed.data);
    return c.json({ valid: true, spec: parsed.data, markdown });
  });
}
