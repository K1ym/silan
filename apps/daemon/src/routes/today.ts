import type { Context, Hono } from "hono";
import { z } from "zod";
import {
  DAILY_COMPARTMENT_ID,
  DailyDateKeySchema,
  DailyMonthKeySchema,
  IdSchema,
  NOTE_BLOCK_KINDS,
  PERSONAL_KNOWLEDGE_COMPARTMENT_ID,
  PERSONAL_KNOWLEDGE_SPACE_ID,
  PinTodayWidgetBodySchema,
  ReplaceNoteMountsInputSchema,
  surfaceSpecToCleanMarkdown,
  UpdateTodayWidgetBodySchema,
  type NoteMountRoutePort,
  type TodayNoteRoutePort,
} from "../../../../packages/contracts/src/index.ts";
import {
  HumanBlockProtectedError,
  NoteBoundaryError,
  NoteNotFoundError,
  NoteValidationError,
  RevisionConflictError,
} from "../../../../packages/notes/src/index.ts";
import {
  deriveActorId,
  isIsolatedCompartmentId,
  isUnrestrictedHuman,
  parseJsonBody,
  readRawJsonBody,
  resolveAuthorizedSpaceId,
} from "./helpers.ts";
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
} from "../security/shared-space-policy.ts";
import type {
  AuthSecurityDeps,
  DaemonAuthContext,
  DaemonVariables,
  RouteMemoryWikiDeps,
  RouteNotesDeps,
  RouteStorageCoreDeps,
} from "../types.ts";

type TodayRouteDeps = Pick<RouteStorageCoreDeps, "kernel" | "store" | "nowMs"> &
  Pick<AuthSecurityDeps, "getLeakFirewallForAuth" | "scanner" | "getScannerForSpace"> &
  Partial<Pick<AuthSecurityDeps, "leakFirewall" | "getLeakFirewallForSpace">> &
  Pick<RouteMemoryWikiDeps, "memoryStore" | "idleCognitionScheduler"> &
  Pick<RouteNotesDeps, "noteStore">;

const NoteBlockKindSchema = z.enum(NOTE_BLOCK_KINDS);

const HttpDailyBlockDraftSchema = z
  .object({
    id: IdSchema.optional(),
    kind: NoteBlockKindSchema,
    headingLevel: z.number().int().min(1).max(6).nullable().optional(),
    content: z.string().max(64_000),
    sourceRef: z.string().trim().min(1).max(512).optional(),
  })
  .strict();

const UpsertDailyNoteBodySchema = z
  .object({
    baseRevision: z.number().int().min(1).optional(),
    title: z.string().trim().min(1).max(300).optional(),
    markdown: z.string().max(2_000_000).optional(),
    blocks: z.array(HttpDailyBlockDraftSchema).max(2048).optional(),
    tags: z.array(z.string().trim().min(1).max(64)).max(32).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.blocks !== undefined && v.markdown !== undefined) {
      ctx.addIssue({ code: "custom", message: "Provide either 'blocks' or 'markdown', not both" });
    }
  });

const RecommendMountsBodySchema = z.object({ limit: z.number().int().min(1).max(20).optional() }).strict();
const FORBIDDEN_AUTHOR_FIELDS = new Set(["author", "actorId", "attribution"]);
const FORBIDDEN_WIDGET_ENVELOPE_FIELDS = new Set([
  "author",
  "actorId",
  "attribution",
  "pinnedByActorId",
  "compartmentId",
  "sourceCompartmentId",
]);

function findForgedTopLevelWidgetField(raw: unknown): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  for (const k of Object.keys(raw as Record<string, unknown>)) {
    if (FORBIDDEN_WIDGET_ENVELOPE_FIELDS.has(k)) return k;
  }
  return null;
}

function collectWidgetSecretScanStrings(value: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 16 || value === null || value === undefined) return out;
  if (typeof value === "string") {
    if (value.length > 0) out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectWidgetSecretScanStrings(item, out, depth + 1);
    return out;
  }
  if (typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k.length > 0) out.push(k);
      collectWidgetSecretScanStrings(v, out, depth + 1);
    }
  }
  return out;
}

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

function collectTodayExclusions(
  deps: TodayRouteDeps,
  opts?: { includeArchived?: boolean },
): { excludedCompartmentIds: string[]; excludedBotIds: string[] } {
  const live = collectLiveMemoryExclusions(deps, { callerMode: "silan_brain" });
  const excluded = new Set<string>(live.excludedCompartmentIds ?? []);
  for (const cmp of listSharedSpaceCompartmentIds(deps)) excluded.add(cmp);
  for (const sp of deps.store.listSpaces({ includeArchived: true })) {
    if (sp.status === "dropped" || (!opts?.includeArchived && sp.lifecycleState === "archived")) excluded.add(sp.compartmentId);
  }
  for (const cmp of deps.store.isolated.listAllIsolatedCompartmentIds()) excluded.add(cmp);
  return { excludedCompartmentIds: [...excluded], excludedBotIds: live.excludedBotIds ?? [] };
}

function mapRouteNoteError(c: Context<{ Variables: DaemonVariables }>, err: unknown) {
  if (err instanceof RevisionConflictError) {
    return c.json({ error: err.message, code: "revision_conflict", noteId: err.noteId, expectedRevision: err.expectedRevision, actualRevision: err.actualRevision, conflicts: err.conflicts }, 409);
  }
  if (err instanceof HumanBlockProtectedError) {
    return c.json({ error: err.message, code: "human_block_protected", noteId: err.noteId, blockId: err.blockId, attemptedBy: err.attemptedBy, actualRevision: err.actualRevision, conflicts: err.conflicts }, 403);
  }
  if (err instanceof NoteNotFoundError) return c.json({ error: err.message, code: "note_not_found" }, 404);
  if (err instanceof NoteBoundaryError) return c.json({ error: err.message, code: "note_boundary_violation" }, 403);
  if (err instanceof NoteValidationError) return c.json({ error: err.message, code: "note_validation_error" }, 400);
  return c.json({ error: err instanceof Error ? err.message : "TodayRouteFailed" }, 400);
}

/** Registers Today daily note routes and multi-space zero-copy Note Mount routes. */
export function registerTodayAndMountRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: TodayRouteDeps,
  ports: { todayPort: TodayNoteRoutePort; mountPort: NoteMountRoutePort },
): void {
  const scanTodayWritePayload = (
    auth: DaemonAuthContext,
    spaceId: string,
    source: string,
    texts: readonly (string | null | undefined)[],
  ) => {
    const isShared = spaceId !== PERSONAL_KNOWLEDGE_SPACE_ID && getSharedSpaceStrictCompartment(deps, spaceId) !== null;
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
  const resolveNoteAccess = (c: Context<{ Variables: DaemonVariables }>, noteId: string) => {
    const auth = c.get("auth");
    const note = deps.noteStore.getNote(noteId);
    if (!note) return { ok: false as const, res: c.json({ error: "NoteNotFound" }, 404) };
    if (note.spaceId === PERSONAL_KNOWLEDGE_SPACE_ID) {
      if (!isUnrestrictedHuman(auth)) {
        return { ok: false as const, res: c.json({ error: "SovereignGateDenied: personal note mounts require unrestricted human authority" }, 403) };
      }
    } else {
      const scope = resolveAuthorizedSpaceId(auth, note.spaceId);
      if (!scope.ok) return { ok: false as const, res: c.json({ error: scope.error }, scope.status) };
      const sp = deps.store.getSpace(note.spaceId);
      if (sp && isSpaceCompartmentShredded(deps, sp)) {
        return { ok: false as const, res: c.json({ error: `CompartmentShredded: compartment '${sp.compartmentId}' was crypto-shredded` }, 410) };
      }
      markSharedSpaceResponse(c, deps, note.spaceId);
    }
    if (isCompartmentShreddedAnywhere(deps, note.compartmentId)) {
      return { ok: false as const, res: c.json({ error: `CompartmentShredded: compartment '${note.compartmentId}' was crypto-shredded` }, 410) };
    }
    return { ok: true as const, note };
  };

  app.get("/api/today/calendar", (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) return c.json({ error: "SovereignGateDenied: Today calendar requires unrestricted human authority" }, 403);
    const rawMonth = c.req.query("month") ?? new Date(deps.nowMs()).toISOString().slice(0, 7);
    const monthParsed = DailyMonthKeySchema.safeParse(rawMonth);
    if (!monthParsed.success) return c.json({ error: `ValidationError: month ${monthParsed.error.issues[0]?.message ?? "Expected YYYY-MM"}` }, 400);
    const includeArchived = c.req.query("includeArchived") === "true";
    const exclusions = collectTodayExclusions(deps, { includeArchived });
    return c.json(
      ports.todayPort.getDailyCalendarMonth({
        month: monthParsed.data,
        excludedCompartmentIds: exclusions.excludedCompartmentIds,
        excludedBotIds: exclusions.excludedBotIds,
        includeArchived,
      }),
    );
  });

  app.get("/api/today/note/:date", (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) return c.json({ error: "SovereignGateDenied: Today daily note requires unrestricted human authority" }, 403);
    const dateParsed = DailyDateKeySchema.safeParse(c.req.param("date"));
    if (!dateParsed.success) return c.json({ error: `ValidationError: date ${dateParsed.error.issues[0]?.message ?? "Expected YYYY-MM-DD"}` }, 400);
    if (isCompartmentShreddedAnywhere(deps, DAILY_COMPARTMENT_ID)) {
      return c.json({ error: `CompartmentShredded: compartment '${DAILY_COMPARTMENT_ID}' was crypto-shredded` }, 410);
    }
    const exclusions = collectTodayExclusions(deps);
    try {
      return c.json(
        ports.todayPort.getDailySnapshot({
          date: dateParsed.data,
          ensureNote: c.req.query("ensure") === "true",
          actorId: deriveActorId(auth),
          excludedCompartmentIds: exclusions.excludedCompartmentIds,
          excludedBotIds: exclusions.excludedBotIds,
        }),
      );
    } catch (err) {
      return mapRouteNoteError(c, err);
    }
  });

  app.put("/api/today/note/:date", async (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) return c.json({ error: "SovereignGateDenied: editing Today daily note requires unrestricted human authority" }, 403);
    const dateParsed = DailyDateKeySchema.safeParse(c.req.param("date"));
    if (!dateParsed.success) return c.json({ error: `ValidationError: date ${dateParsed.error.issues[0]?.message ?? "Expected YYYY-MM-DD"}` }, 400);
    if (isCompartmentShreddedAnywhere(deps, DAILY_COMPARTMENT_ID)) {
      return c.json({ error: `CompartmentShredded: compartment '${DAILY_COMPARTMENT_ID}' was crypto-shredded` }, 410);
    }

    const rawRead = await readRawJsonBody(c.req.raw);
    if (!rawRead.ok) return c.json({ error: rawRead.error }, 400);
    const forged = findForgedAuthorField(rawRead.raw);
    if (forged) {
      return c.json({ error: `SovereignGateDenied: client-supplied '${forged}' is forbidden; note authorship is derived strictly from server auth context` }, 403);
    }

    const parsed = UpsertDailyNoteBodySchema.safeParse(rawRead.raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }
    const body = parsed.data;
    const scanRes = scanTodayWritePayload(auth, PERSONAL_KNOWLEDGE_SPACE_ID, "today.note.upsert", [
      body.title,
      body.markdown,
      ...(body.blocks?.flatMap((b) => [b.content, b.sourceRef]) ?? []),
    ]);
    if (!scanRes.clean) {
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }

    try {
      const note = ports.todayPort.upsertDailyNote({
        date: dateParsed.data, actorId: deriveActorId(auth), author: "user",
        baseRevision: body.baseRevision, title: body.title, markdown: body.markdown, blocks: body.blocks, tags: body.tags, nowMs: deps.nowMs(),
      });
      deps.store.emitEvent({
        type: note.revision === 1 && body.baseRevision === undefined ? "note.created" : "note.updated",
        spaceId: note.spaceId, entityId: note.id, authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { title: note.title, revision: note.revision, blockCount: note.blocks.length },
      });
      deps.idleCognitionScheduler?.recordHumanNoteEdit(note.spaceId, note.id, note.blocks.map((b) => b.id));
      return c.json({ note });
    } catch (err) {
      return mapRouteNoteError(c, err);
    }
  });

  app.get("/api/today/widgets", (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: Today widgets require unrestricted human authority" }, 403);
    }
    if (isCompartmentShreddedAnywhere(deps, DAILY_COMPARTMENT_ID)) {
      return c.json({ error: `CompartmentShredded: compartment '${DAILY_COMPARTMENT_ID}' was crypto-shredded` }, 410);
    }
    const exclusions = collectTodayExclusions(deps);
    return c.json(deps.noteStore.listPinnedTodayWidgets({ excludedCompartmentIds: exclusions.excludedCompartmentIds }));
  });

  app.post("/api/today/widgets", async (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) {
      return c.json({ error: "SovereignGateDenied: pinning Today widgets requires unrestricted human authority" }, 403);
    }
    if (isCompartmentShreddedAnywhere(deps, DAILY_COMPARTMENT_ID)) {
      return c.json({ error: `CompartmentShredded: compartment '${DAILY_COMPARTMENT_ID}' was crypto-shredded` }, 410);
    }
    const rawRead = await readRawJsonBody(c.req.raw);
    if (!rawRead.ok) return c.json({ error: rawRead.error }, 400);
    const forged = findForgedTopLevelWidgetField(rawRead.raw);
    if (forged) {
      return c.json(
        { error: `SovereignGateDenied: client-supplied '${forged}' is forbidden; widget provenance is server-derived` },
        403,
      );
    }
    const parsed = PinTodayWidgetBodySchema.safeParse(rawRead.raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }
    const body = parsed.data;
    let sourceCompartmentId: string;
    if (body.spaceId === PERSONAL_KNOWLEDGE_SPACE_ID) {
      if (isCompartmentShreddedAnywhere(deps, PERSONAL_KNOWLEDGE_COMPARTMENT_ID)) {
        return c.json({ error: `CompartmentShredded: compartment '${PERSONAL_KNOWLEDGE_COMPARTMENT_ID}' was crypto-shredded` }, 410);
      }
      sourceCompartmentId = PERSONAL_KNOWLEDGE_COMPARTMENT_ID;
    } else {
      const srcSpace = deps.store.getSpace(body.spaceId);
      if (!srcSpace) return c.json({ error: `SpaceNotFound: '${body.spaceId}'` }, 404);
      if (isIsolatedCompartmentId(srcSpace.compartmentId)) {
        return c.json({ error: "IsolatedCompartmentDenied" }, 403);
      }
      if (isSpaceCompartmentShredded(deps, srcSpace)) {
        return c.json({ error: `CompartmentShredded: compartment '${srcSpace.compartmentId}' was crypto-shredded` }, 410);
      }
      if (srcSpace.spaceKind === "shared" || getSharedSpaceStrictCompartment(deps, srcSpace.id) !== null) {
        return c.json(
          { error: "SharedSpaceTodayWidgetBlocked: Mode A Shared Space surfaces cannot be pinned to personal Today" },
          403,
        );
      }
      if (srcSpace.lifecycleState === "archived" || srcSpace.status === "dropped") {
        return c.json({ error: `SpaceArchived: wake space '${srcSpace.id}' first` }, 409);
      }
      sourceCompartmentId = srcSpace.compartmentId;
    }

    if (body.binding?.spaceId !== undefined && body.binding.spaceId !== body.spaceId) {
      return c.json({ error: "CrossSpaceBindingDenied: widget binding.spaceId must match spaceId" }, 403);
    }
    if (body.surfaceSpec.binding?.spaceId !== undefined && body.surfaceSpec.binding.spaceId !== body.spaceId) {
      return c.json({ error: "CrossSpaceBindingDenied: surfaceSpec.binding.spaceId must match spaceId" }, 403);
    }
    if (body.canvasId) {
      try {
        const canvas = deps.noteStore.getCanvas(body.canvasId, { spaceId: body.spaceId });
        if (!canvas) return c.json({ error: `CanvasNotFound: '${body.canvasId}'` }, 404);
      } catch (err) {
        return mapRouteNoteError(c, err);
      }
    }
    const referencedNoteIds = new Set<string>();
    if (body.noteId) referencedNoteIds.add(body.noteId);
    if (body.binding?.noteId) referencedNoteIds.add(body.binding.noteId);
    if (body.surfaceSpec.binding?.noteId) referencedNoteIds.add(body.surfaceSpec.binding.noteId);
    for (const noteId of referencedNoteIds) {
      try {
        const note = deps.noteStore.getNote(noteId, { spaceId: body.spaceId });
        if (!note) return c.json({ error: `NoteNotFound: '${noteId}'` }, 404);
      } catch (err) {
        return mapRouteNoteError(c, err);
      }
    }

    const scanRes = scanTodayWritePayload(auth, body.spaceId, "today.widget.pin", [
      surfaceSpecToCleanMarkdown(body.surfaceSpec),
      ...collectWidgetSecretScanStrings({ title: body.title, surfaceSpec: body.surfaceSpec, binding: body.binding }),
    ]);
    if (!scanRes.clean) {
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }

    const exclusions = collectTodayExclusions(deps);
    try {
      const pinned = deps.noteStore.pinTodayWidget({
        ...body,
        compartmentId: DAILY_COMPARTMENT_ID,
        sourceCompartmentId,
        pinnedByActorId: deriveActorId(auth),
        excludedCompartmentIds: exclusions.excludedCompartmentIds,
        nowMs: deps.nowMs(),
      });
      deps.idleCognitionScheduler?.recordForegroundActivity();
      return c.json(pinned, 201);
    } catch (err) {
      return mapRouteNoteError(c, err);
    }
  });

  app.patch("/api/today/widgets/:widgetId", async (c) => {
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) {
      return c.json({ error: "SovereignGateDenied: updating Today widgets requires unrestricted human authority" }, 403);
    }
    if (isCompartmentShreddedAnywhere(deps, DAILY_COMPARTMENT_ID)) {
      return c.json({ error: `CompartmentShredded: compartment '${DAILY_COMPARTMENT_ID}' was crypto-shredded` }, 410);
    }
    const idParsed = IdSchema.safeParse(c.req.param("widgetId"));
    if (!idParsed.success) return c.json({ error: "InvalidWidgetId" }, 400);
    const existing = deps.noteStore.getPinnedTodayWidget(idParsed.data);
    if (!existing) return c.json({ error: "TodayWidgetNotFound" }, 404);
    if (isCompartmentShreddedAnywhere(deps, existing.sourceCompartmentId)) {
      return c.json({ error: `CompartmentShredded: compartment '${existing.sourceCompartmentId}' was crypto-shredded` }, 410);
    }
    const exclusions = collectTodayExclusions(deps);
    if (exclusions.excludedCompartmentIds.includes(existing.sourceCompartmentId)) {
      return c.json({ error: "TodayWidgetNotFound" }, 404);
    }

    const rawRead = await readRawJsonBody(c.req.raw);
    if (!rawRead.ok) return c.json({ error: rawRead.error }, 400);
    const forged = findForgedTopLevelWidgetField(rawRead.raw);
    if (forged) {
      return c.json(
        { error: `SovereignGateDenied: client-supplied '${forged}' is forbidden; widget provenance is server-derived` },
        403,
      );
    }
    const parsed = UpdateTodayWidgetBodySchema.safeParse(rawRead.raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }
    if (parsed.data.binding?.spaceId !== undefined && parsed.data.binding.spaceId !== existing.spaceId) {
      return c.json({ error: "CrossSpaceBindingDenied: widget binding.spaceId must match widget spaceId" }, 403);
    }
    if (parsed.data.surfaceSpec?.binding?.spaceId !== undefined && parsed.data.surfaceSpec.binding.spaceId !== existing.spaceId) {
      return c.json({ error: "CrossSpaceBindingDenied: surfaceSpec.binding.spaceId must match widget spaceId" }, 403);
    }
    const referencedNoteIds = new Set<string>();
    if (parsed.data.binding?.noteId) referencedNoteIds.add(parsed.data.binding.noteId);
    if (parsed.data.surfaceSpec?.binding?.noteId) referencedNoteIds.add(parsed.data.surfaceSpec.binding.noteId);
    for (const noteId of referencedNoteIds) {
      try {
        const note = deps.noteStore.getNote(noteId, { spaceId: existing.spaceId });
        if (!note) return c.json({ error: `NoteNotFound: '${noteId}'` }, 404);
      } catch (err) {
        return mapRouteNoteError(c, err);
      }
    }
    if (parsed.data.title !== undefined || parsed.data.surfaceSpec !== undefined || parsed.data.binding !== undefined) {
      const scanRes = scanTodayWritePayload(auth, existing.spaceId, "today.widget.update", [
        parsed.data.surfaceSpec ? surfaceSpecToCleanMarkdown(parsed.data.surfaceSpec) : undefined,
        ...collectWidgetSecretScanStrings({
          title: parsed.data.title,
          surfaceSpec: parsed.data.surfaceSpec,
          binding: parsed.data.binding,
        }),
      ]);
      if (!scanRes.clean) {
        return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
      }
    }
    try {
      const widget = deps.noteStore.updatePinnedTodayWidget(idParsed.data, { ...parsed.data, nowMs: deps.nowMs() });
      deps.idleCognitionScheduler?.recordForegroundActivity();
      return c.json({ widget });
    } catch (err) {
      return mapRouteNoteError(c, err);
    }
  });

  app.delete("/api/today/widgets/:widgetId", (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json({ error: "SovereignGateDenied: unpinning Today widgets requires unrestricted human authority" }, 403);
    }
    if (isCompartmentShreddedAnywhere(deps, DAILY_COMPARTMENT_ID)) {
      return c.json({ error: `CompartmentShredded: compartment '${DAILY_COMPARTMENT_ID}' was crypto-shredded` }, 410);
    }
    const idParsed = IdSchema.safeParse(c.req.param("widgetId"));
    if (!idParsed.success) return c.json({ error: "InvalidWidgetId" }, 400);
    try {
      const unpinned = deps.noteStore.unpinTodayWidget(idParsed.data);
      deps.idleCognitionScheduler?.recordForegroundActivity();
      return c.json(unpinned);
    } catch (err) {
      return mapRouteNoteError(c, err);
    }
  });

  app.post("/api/notes/:id/mounts/recommend", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) return c.json({ error: "SovereignGateDenied: mount recommendations require human authority" }, 403);
    const idParsed = IdSchema.safeParse(c.req.param("id"));
    if (!idParsed.success) return c.json({ error: "InvalidNoteId" }, 400);
    const access = resolveNoteAccess(c, idParsed.data);
    if (!access.ok) return access.res;

    let limit = 5;
    const rawText = await c.req.raw.text();
    if (rawText.trim().length > 0) {
      let rawJson: unknown;
      try { rawJson = JSON.parse(rawText); } catch { return c.json({ error: "InvalidJsonBody" }, 400); }
      const parsedBody = RecommendMountsBodySchema.safeParse(rawJson);
      if (!parsedBody.success) {
        const issue = parsedBody.error.issues[0];
        return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
      }
      if (parsedBody.data.limit !== undefined) limit = parsedBody.data.limit;
    }

    const candidateSpaces = deps.store
      .listSpaces({ includeArchived: false })
      .filter((s) =>
        s.lifecycleState === "active" && s.status !== "dropped" &&
        s.spaceKind !== "shared" && getSharedSpaceStrictCompartment(deps, s.id) === null &&
        !isSpaceCompartmentShredded(deps, s) && (isUnrestrictedHuman(auth) || !auth.spaceId || s.id === auth.spaceId),
      )
      .map((s) => ({ id: s.id, name: s.name, description: s.description, tags: s.tags ?? [], compartmentId: s.compartmentId }));

    try {
      const recommendations = ports.mountPort.recommendMounts({ noteId: idParsed.data, candidateSpaces, limit });
      return c.json({ noteId: idParsed.data, recommendations });
    } catch (err) {
      return mapRouteNoteError(c, err);
    }
  });

  app.get("/api/notes/:id/mounts", (c) => {
    const idParsed = IdSchema.safeParse(c.req.param("id"));
    if (!idParsed.success) return c.json({ error: "InvalidNoteId" }, 400);
    const access = resolveNoteAccess(c, idParsed.data);
    if (!access.ok) return access.res;
    const info = ports.mountPort.listMounts(idParsed.data);
    if (!info) return c.json({ error: "NoteNotFound" }, 404);
    return c.json({ noteId: idParsed.data, ownershipMode: info.ownershipMode, mounts: info.mounts });
  });

  app.put("/api/notes/:id/mounts", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) return c.json({ error: "SovereignGateDenied: modifying note mounts requires human authority" }, 403);
    const idParsed = IdSchema.safeParse(c.req.param("id"));
    if (!idParsed.success) return c.json({ error: "InvalidNoteId" }, 400);
    const access = resolveNoteAccess(c, idParsed.data);
    if (!access.ok) return access.res;

    const parsed = await parseJsonBody(c.req.raw, ReplaceNoteMountsInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;
    if (body.mounts === undefined && body.sharedSnapshotTargetSpaceId === undefined) {
      return c.json({ error: "ValidationError: provide 'mounts' or 'sharedSnapshotTargetSpaceId'" }, 400);
    }

    let updatedMounts: ReturnType<NoteMountRoutePort["replaceMounts"]> | undefined;
    if (body.mounts !== undefined) {
      const resolvedMounts: Array<{ spaceId: string; spaceCompartmentId: string; mountScope: "page" | "block"; blockId?: string }> = [];
      for (const m of body.mounts) {
        if (getSharedSpaceStrictCompartment(deps, m.spaceId) !== null) {
          return c.json(
            { error: "SharedSpaceLiveMountBlocked: Mode A Shared Spaces prohibit live personal note mounts; use confirmed shared_snapshot instead", spaceId: m.spaceId },
            403,
          );
        }
        const targetSpace = deps.store.getSpace(m.spaceId);
        if (!targetSpace) return c.json({ error: `SpaceNotFound: '${m.spaceId}'` }, 404);
        if (isSpaceCompartmentShredded(deps, targetSpace)) return c.json({ error: `CompartmentShredded: space '${targetSpace.id}' was crypto-shredded` }, 410);
        if (targetSpace.lifecycleState === "archived" || targetSpace.status === "dropped") return c.json({ error: `SpaceArchived: wake space '${targetSpace.id}' first` }, 409);
        if (!isUnrestrictedHuman(auth)) {
          const scope = resolveAuthorizedSpaceId(auth, targetSpace.id);
          if (!scope.ok) return c.json({ error: scope.error }, scope.status);
        }
        resolvedMounts.push({ spaceId: targetSpace.id, spaceCompartmentId: targetSpace.compartmentId, mountScope: m.mountScope, blockId: m.blockId });
      }
      try {
        updatedMounts = ports.mountPort.replaceMounts({ noteId: idParsed.data, mounts: resolvedMounts, mountedBy: deriveActorId(auth), nowMs: deps.nowMs() });
      } catch (err) {
        return mapRouteNoteError(c, err);
      }
    }

    if (body.sharedSnapshotTargetSpaceId !== undefined) {
      if (body.confirmSharedSnapshot !== true) {
        return c.json({ error: "ConfirmationRequired: creating a shared_snapshot requires explicit confirmation" }, 400);
      }
      const targetSpace = deps.store.getSpace(body.sharedSnapshotTargetSpaceId);
      if (!targetSpace) return c.json({ error: `SpaceNotFound: '${body.sharedSnapshotTargetSpaceId}'` }, 404);
      if (isSpaceCompartmentShredded(deps, targetSpace)) return c.json({ error: `CompartmentShredded: space '${targetSpace.id}' was crypto-shredded` }, 410);
      if (targetSpace.lifecycleState === "archived" || targetSpace.status === "dropped") return c.json({ error: `SpaceArchived: wake space '${targetSpace.id}' first` }, 409);
      if (!isUnrestrictedHuman(auth)) {
        const scope = resolveAuthorizedSpaceId(auth, targetSpace.id);
        if (!scope.ok) return c.json({ error: scope.error }, scope.status);
      }

      const fullNoteText = [access.note.title, ...access.note.tags, ...access.note.blocks.map((b) => b.content)].join("\n");
      const verdict = deps.getLeakFirewallForAuth(auth).inspect(fullNoteText);
      if (verdict.action !== "allow") {
        deps.store.emitEvent({
          type: "secret.scan_blocked",
          spaceId: targetSpace.id,
          authorityEpoch: deps.kernel.getAuthorityEpoch(),
          payload: { source: "note.shared_snapshot", action: verdict.action, findingCount: verdict.findings.length, kinds: verdict.findings.map((f) => f.kind) },
        });
        return c.json({ error: "OutboundLeakBlocked", action: verdict.action, findings: verdict.findings }, 400);
      }

      try {
        const snapshotNote = ports.mountPort.createSharedSpaceSnapshot({
          sourceNoteId: idParsed.data, targetSpaceId: targetSpace.id, targetCompartmentId: targetSpace.compartmentId,
          actorId: deriveActorId(auth), nowMs: deps.nowMs(),
        });
        markSharedSpaceResponse(c, deps, targetSpace.id);
        deps.store.emitEvent({
          type: "note.created", spaceId: targetSpace.id, entityId: snapshotNote.id, authorityEpoch: deps.kernel.getAuthorityEpoch(),
          payload: { title: snapshotNote.title, revision: snapshotNote.revision, blockCount: snapshotNote.blocks.length, ownershipMode: "shared_snapshot" },
        });
        deps.idleCognitionScheduler?.recordForegroundActivity();
        return c.json({ snapshotNote, ...(updatedMounts !== undefined ? { mounts: updatedMounts } : {}) }, 201);
      } catch (err) {
        return mapRouteNoteError(c, err);
      }
    }

    deps.idleCognitionScheduler?.recordForegroundActivity();
    return c.json({ noteId: idParsed.data, mounts: updatedMounts ?? [] });
  });
}
