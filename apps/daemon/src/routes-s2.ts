import type { Hono } from "hono";
import { z } from "zod";
import {
  stageOrExecuteCoEditBatch,
  undoBatchCoEdit,
} from "../../../packages/cognition/src/index.ts";
import {
  IdSchema,
  S2BatchFilePatchSchema,
  S2BatchNotePatchSchema,
  S2_MAX_COEDIT_TARGETS,
  attenuateBotCapPreset,
} from "../../../packages/contracts/src/index.ts";
import type { Right } from "../../../packages/kernel/src/index.ts";
import { redactOutboundWireText, redactOutboundWireUnknown } from "../../../packages/ports/src/executor/index.ts";
import { createLinkedTurnAbort } from "./runtime-bot-turn.ts";
import { deriveActorId, parseJsonBody, resolveAuthorizedSpaceId } from "./route-helpers.ts";
import { registerS2AssetRoutes } from "./routes-s2-assets.ts";
import { registerS2ControlRoutes } from "./routes-s2-control.ts";
import { resolveFileWriteTrustActor } from "./routes-trust-cells.ts";
import { isSpaceCompartmentShredded } from "./runtime-basis.ts";
import { executeS2FiberResume } from "./s2-resume-runner.ts";
import { createS2BatchSagaBackend, mintSpaceS2Cap } from "./s2-tool-backend.ts";
import type { DaemonRouterDeps, DaemonVariables } from "./types.ts";

const ResumeS2FiberBodySchema = z
  .object({
    approved: z.boolean(),
    reason: z.string().trim().max(500).optional(),
    continueRun: z.boolean().default(false),
    stream: z.boolean().default(false),
  })
  .strict();

const StageS2BatchBodySchema = z
  .object({
    summary: z.string().trim().min(1).max(500),
    files: z.array(S2BatchFilePatchSchema).max(S2_MAX_COEDIT_TARGETS).default([]),
    notes: z.array(S2BatchNotePatchSchema).max(S2_MAX_COEDIT_TARGETS).default([]),
    botId: IdSchema.optional(),
    forceAsk: z.boolean().optional(),
    ineligibleReason: z.string().trim().min(1).max(200).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    const total = v.files.length + v.notes.length;
    if (total < 1) {
      ctx.addIssue({ code: "custom", message: "At least one file or note patch is required" });
    }
    if (total > S2_MAX_COEDIT_TARGETS) {
      ctx.addIssue({
        code: "custom",
        message: `Co-edit batch exceeds hard ceiling of ${S2_MAX_COEDIT_TARGETS} targets`,
      });
    }
  });

function mapS2ErrorStatus(msg: string): 400 | 403 | 404 | 409 | 410 | 422 {
  if (msg.includes("CompartmentShredded")) return 410;
  if (msg.includes("SecretLeakBlocked")) return 422;
  if (msg.includes("NotFound")) return 404;
  if (
    msg.includes("CapCeilingDenied") ||
    msg.includes("SovereignGateDenied") ||
    msg.includes("PathOutsideMount") ||
    msg.includes("PathTraversal") ||
    msg.includes("SymlinkEscape") ||
    msg.includes("HumanBlockProtected")
  ) {
    return 403;
  }
  if (
    msg.includes("PreStateMismatch") ||
    msg.includes("NoteRevisionConflict") ||
    msg.includes("FiberAlreadySettled") ||
    msg.includes("BatchManifestNotStaged") ||
    msg.includes("BatchNotUndoable") ||
    msg.includes("StaleRunBasis") ||
    msg.includes("SpaceArchived")
  ) {
    return 409;
  }
  return 400;
}

/**
 * Registers Wave E1 S2 Co-Edit Batch & Suspended Fiber management endpoints:
 * - `GET /api/spaces/:id/s2/batches`
 * - `GET /api/spaces/:id/s2/batches/:batchId`
 * - `POST /api/spaces/:id/s2/batches`
 * - `POST /api/spaces/:id/s2/fibers/:fiberId/resume`
 * - `POST /api/spaces/:id/s2/batches/:batchId/undo`
 */
export function registerS2Routes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: DaemonRouterDeps,
): void {
  registerS2AssetRoutes(app, deps);
  registerS2ControlRoutes(app, deps);
  app.get("/api/spaces/:id/s2/batches", (c) => {
    const spaceId = c.req.param("id");
    const auth = c.get("auth");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
    }
    const backend = createS2BatchSagaBackend({
      deps,
      auth,
      space,
      actorId: deriveActorId(auth),
      runId: null,
    });
    const spaceRed = deps.getRedactorForSpace(space.id);
    return c.json(redactOutboundWireUnknown({ batches: backend.listBatchManifests() }, spaceRed, deps.redactor));
  });

  app.get("/api/spaces/:id/s2/batches/:batchId", (c) => {
    const spaceId = c.req.param("id");
    const batchId = c.req.param("batchId");
    const auth = c.get("auth");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
    }
    const backend = createS2BatchSagaBackend({
      deps,
      auth,
      space,
      actorId: deriveActorId(auth),
      runId: null,
    });
    const batch = backend.loadBatchManifest(batchId);
    if (!batch || batch.spaceId !== space.id) return c.json({ error: "BatchManifestNotFound" }, 404);
    const spaceRed = deps.getRedactorForSpace(space.id);
    return c.json(redactOutboundWireUnknown({ batch }, spaceRed, deps.redactor));
  });

  app.post("/api/spaces/:id/s2/batches", async (c) => {
    const spaceId = c.req.param("id");
    const auth = c.get("auth");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
    }
    if (space.lifecycleState === "archived") {
      return c.json({ error: `SpaceArchived: space '${space.id}' is archived` }, 409);
    }

    const parsed = await parseJsonBody(c.req.raw, StageS2BatchBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const { botId, forceAsk, ineligibleReason, ...batchInput } = parsed.data;
    if (!auth.isHuman && ineligibleReason !== undefined) {
      return c.json({ error: "SovereignGateDenied: non-human callers cannot set ineligibleReason" }, 403);
    }
    const actorRes = resolveFileWriteTrustActor({ deps, auth, spaceId: space.id, botId });
    if (!actorRes.ok) return c.json({ error: actorRes.error }, actorRes.status);
    const bot = actorRes.botId ? (deps.store.bots.getBot(actorRes.botId) ?? null) : null;

    let allowedRights: Right[] = ["ReadPlain", "Propose", "Commit"];
    let allowFileWrite = true;
    if (bot) {
      const mount = deps.store.bots.listSpaceBots(space.id).find((sb) => sb.botId === bot.id && sb.status === "active");
      if (!mount || bot.lifecycleState === "archived") {
        return c.json({ error: `BotNotMountedInSpace: bot '${bot.id}' is not active in space '${space.id}'` }, 403);
      }
      const effCap = attenuateBotCapPreset(bot.capPreset, mount.capCeiling);
      if (!effCap.allowedRights.includes("Commit") || (batchInput.files.length > 0 && !effCap.allowFileWrite)) {
        return c.json({ error: `CapCeilingDenied: bot '${bot.id}' lacks required write/commit capability in space '${space.id}'` }, 403);
      }
      allowedRights = effCap.allowedRights as Right[];
      allowFileWrite = effCap.allowFileWrite;
    }
    const effectiveActorScope = bot ? `bot:${bot.id}` : auth.isHuman ? "silan:brain" : actorRes.actorScope;
    const effectiveForceAsk = !auth.isHuman && !bot ? true : forceAsk;

    try {
      const backend = createS2BatchSagaBackend({
        deps,
        auth,
        space,
        bot,
        actorId: deriveActorId(auth),
        actorScope: effectiveActorScope,
        runId: null,
      });
      const cap = mintSpaceS2Cap({
        deps,
        spaceId: space.id,
        compartmentId: space.compartmentId,
        subject: bot ? `bot:${bot.id}` : effectiveActorScope,
        allowedRights,
        allowFileWrite,
      });
      const outcome = await stageOrExecuteCoEditBatch({
        input: batchInput,
        backend,
        kernel: deps.kernel,
        trustCellStore: deps.trustCellStore,
        cap,
        forceAsk: effectiveForceAsk,
        ineligibleReason,
        signal: c.req.raw.signal,
      });
      const spaceRed = deps.getRedactorForSpace(space.id);
      return c.json(redactOutboundWireUnknown(outcome, spaceRed, deps.redactor), outcome.status === "suspended" ? 202 : 200);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const safeErr = redactOutboundWireText(msg, deps.getRedactorForSpace(space.id), deps.redactor);
      return c.json({ error: safeErr }, mapS2ErrorStatus(msg));
    }
  });

  app.post("/api/spaces/:id/s2/fibers/:fiberId/resume", async (c) => {
    const spaceId = c.req.param("id");
    const fiberId = c.req.param("fiberId");
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: resuming a suspended S2 fiber requires human authority" }, 403);
    }
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
    }
    if (space.lifecycleState === "archived") {
      return c.json({ error: `SpaceArchived: space '${space.id}' is archived` }, 409);
    }

    const parsed = await parseJsonBody(c.req.raw, ResumeS2FiberBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    if (parsed.data.stream && parsed.data.continueRun) {
      const enc = new TextEncoder();
      const linked = createLinkedTurnAbort(c.req.raw.signal);
      const sseAuthRed = deps.getRedactorForSpace(space.id);
      const emitFrame = (controller: ReadableStreamDefaultController<Uint8Array>, ev: string, data: unknown) => {
        try {
          controller.enqueue(enc.encode(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          // stream closed by client
        }
      };
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          void (async () => {
            try {
              const outcome = await executeS2FiberResume({
                deps, auth, space, fiberId,
                approved: parsed.data.approved, reason: parsed.data.reason,
                continueRun: true, signal: linked.controller.signal,
                onExecutorEvent: (ev) => {
                  if (ev.type === "tool_start" || ev.type === "tool_update" || ev.type === "tool_end" || ev.type === "s2_status") {
                    emitFrame(controller, ev.type, ev);
                  }
                },
                onModelStreamEvent: (ev) => {
                  if (ev.type === "text_delta" || ev.type === "thinking_delta") {
                    emitFrame(controller, ev.type, { delta: ev.delta });
                  }
                },
              });
              if (outcome.httpStatus !== 200) {
                emitFrame(controller, "error", { status: outcome.httpStatus, ...outcome.body });
              } else {
                emitFrame(controller, "done", outcome.body);
              }
            } catch (err) {
              const safeErr = redactOutboundWireText(err instanceof Error ? err.message : String(err), sseAuthRed, deps.redactor);
              emitFrame(controller, "error", { error: safeErr });
            } finally {
              linked.cleanup();
              try { controller.close(); } catch { /* already closed */ }
            }
          })();
        },
        cancel() {
          if (!linked.controller.signal.aborted) linked.controller.abort(new Error("ClientDisconnected"));
          linked.cleanup();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" },
      });
    }

    const outcome = await executeS2FiberResume({
      deps, auth, space, fiberId,
      approved: parsed.data.approved, reason: parsed.data.reason,
      continueRun: parsed.data.continueRun, signal: c.req.raw.signal,
    });
    return c.json(outcome.body, outcome.httpStatus);
  });

  app.post("/api/spaces/:id/s2/batches/:batchId/undo", async (c) => {
    const spaceId = c.req.param("id");
    const batchId = c.req.param("batchId");
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: undoing an S2 co-edit batch requires human authority" }, 403);
    }
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
    }
    if (space.lifecycleState === "archived") {
      return c.json({ error: `SpaceArchived: space '${space.id}' is archived` }, 409);
    }

    try {
      const backend = createS2BatchSagaBackend({
        deps,
        auth,
        space,
        actorId: deriveActorId(auth),
        runId: null,
      });
      const outcome = await undoBatchCoEdit({
        batchId,
        backend,
        trustCellStore: deps.trustCellStore,
      });
      const spaceRed = deps.getRedactorForSpace(space.id);
      return c.json(redactOutboundWireUnknown(outcome, spaceRed, deps.redactor), 200);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const safeErr = redactOutboundWireText(msg, deps.getRedactorForSpace(space.id), deps.redactor);
      return c.json({ error: safeErr }, mapS2ErrorStatus(msg));
    }
  });
}
