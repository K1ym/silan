import type { Hono } from "hono";
import { z } from "zod";
import {
  stageOrExecuteCoEditBatch,
  undoBatchCoEdit,
} from "../../../../packages/cognition/src/index.ts";
import {
  IdSchema,
  S2BatchFilePatchSchema,
  S2BatchNotePatchSchema,
  S2FollowUpRequestBodySchema,
  S2SoftHarnessPolicySchema,
  S2SteerRequestBodySchema,
  S2_MAX_COEDIT_TARGETS,
  attenuateBotCapPreset,
} from "../../../../packages/contracts/src/index.ts";
import type { Right } from "../../../../packages/kernel/src/index.ts";
import { redactOutboundWireText, redactOutboundWireUnknown } from "../../../../packages/ports/src/executor/index.ts";
import { scrubSecretPatterns } from "../../../../packages/secrets/src/index.ts";
import { isBotCompartmentShredded, isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { createLinkedTurnAbort } from "../runtime/bot-turn.ts";
import { getCallerSpaceScanner } from "../runtime/tools.ts";
import { executeS2FiberResume } from "../s2/resume-runner.ts";
import { createS2BatchSagaBackend, mintSpaceS2Cap } from "../s2/tool-backend.ts";
import { markSharedSpaceResponse } from "../security/shared-space-policy.ts";
import { resolveFileWriteTrustActor } from "../services/trust-cells.ts";
import type { DaemonVariables, RouteSafeDaemonDeps } from "../types.ts";
import { deriveActorId, isUnrestrictedHuman, parseJsonBody, readRawJsonBody, resolveAuthorizedSpaceId } from "./helpers.ts";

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
  deps: RouteSafeDaemonDeps,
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

function registerS2AssetRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: RouteSafeDaemonDeps,
): void {
  app.get("/api/settings/s2-assets", (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json(
        { error: "SovereignGateDenied: reading S2 harness assets requires unrestricted human authority" },
        403,
      );
    }
    if (!deps.s2AssetRegistry) return c.json({ error: "S2AssetRegistryUnavailable" }, 503);
    const snap = deps.s2AssetRegistry.getSnapshot();
    return c.json({
      versionSeq: snap.versionSeq,
      loadedAtMs: snap.loadedAtMs,
      promptBundleHash: snap.promptBundleHash,
      policyHash: snap.policyHash,
      policy: snap.policy,
      slotSources: snap.slotSources,
      lastReloadError: snap.lastReloadError,
      promptSlots: {
        toolPromptNames: Object.keys(snap.prompts.toolPrompts),
        templateNames: Object.keys(snap.prompts.templates),
      },
    });
  });

  app.post("/api/settings/s2-assets/reload", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json(
        { error: "SovereignGateDenied: reloading S2 harness assets requires unrestricted human authority" },
        403,
      );
    }
    if (!deps.s2AssetRegistry) return c.json({ error: "S2AssetRegistryUnavailable" }, 503);
    const outcome = await deps.s2AssetRegistry.reloadNow();
    return c.json(outcome, outcome.ok ? 200 : 422);
  });

  app.put("/api/settings/s2-policy", async (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json(
        { error: "SovereignGateDenied: updating S2 harness policy requires unrestricted human authority" },
        403,
      );
    }
    if (!deps.s2AssetRegistry) return c.json({ error: "S2AssetRegistryUnavailable" }, 503);
    const scrubMsg = (raw: string): string => {
      const r1 = deps.redactor.size() > 0 ? deps.redactor.redactText(raw) : raw;
      return scrubSecretPatterns(scrubSecretPatterns(r1, deps.scanner));
    };
    const rawRes = await readRawJsonBody(c.req.raw);
    if (!rawRes.ok) {
      return c.json({ error: "InvalidJsonBody: expected S2SoftHarnessPolicy JSON object" }, 400);
    }
    const parsed = S2SoftHarnessPolicySchema.safeParse(rawRes.raw);
    if (!parsed.success) {
      return c.json(
        {
          error: "InvalidS2HarnessPolicy",
          issues: parsed.error.issues.map((i) => ({ path: scrubMsg(i.path.join(".")), message: scrubMsg(i.message) })),
        },
        400,
      );
    }
    try {
      const outcome = await deps.s2AssetRegistry.writeAndReloadPolicy(parsed.data);
      if (!outcome.ok) return c.json(outcome, 422);
      const snap = deps.s2AssetRegistry.getSnapshot();
      return c.json({ ...outcome, policy: snap.policy });
    } catch (err) {
      const msg = scrubMsg(err instanceof Error ? err.message : String(err));
      return c.json({ error: msg }, 400);
    }
  });
}

function registerS2ControlRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: RouteSafeDaemonDeps,
): void {
  const handleSpaceControl = (kind: "steer" | "follow_up") => async (c: {
    req: { param: (name: string) => string; raw: Request };
    get: (name: "auth") => DaemonVariables["auth"];
    set: (name: "sharedSpaceId", v: string) => void;
    json: (body: unknown, status?: number) => Response;
  }) => {
    const spaceId = c.req.param("id");
    const runId = c.req.param("runId");
    const auth = c.get("auth");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);

    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    markSharedSpaceResponse(c, deps, space.id);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
    }
    if (space.lifecycleState === "archived") {
      return c.json({ error: `SpaceArchived: wake space '${space.id}' before controlling S2 runs` }, 409);
    }

    const parsed =
      kind === "steer"
        ? await parseJsonBody(c.req.raw, S2SteerRequestBodySchema)
        : await parseJsonBody(c.req.raw, S2FollowUpRequestBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    const entry = deps.activeS2RunAborts.get(runId);
    if (
      !entry ||
      entry.spaceId !== space.id ||
      !entry.steerQueue ||
      entry.controller.signal.aborted ||
      entry.steerQueue.isClosed()
    ) {
      return c.json({ error: "RunNotActive" }, 404);
    }

    const actorId = deriveActorId(auth);
    if (!entry.ownerActorId || entry.ownerActorId !== actorId) {
      return c.json(
        { error: "RunOwnershipMismatch: cannot inject messages into another principal's active S2 run" },
        403,
      );
    }

    const callerScanner = getCallerSpaceScanner(deps, auth, space);
    const callerScan = callerScanner.scan(parsed.data.message);
    if (!callerScan.clean) {
      deps.store.emitEvent({
        type: "secret.scan_blocked",
        spaceId: space.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { source: `s2.${kind}`, findingCount: callerScan.findings.length },
      });
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: callerScan.findings }, 400);
    }

    const enq =
      kind === "steer"
        ? entry.steerQueue.enqueueSteer(parsed.data.message, actorId, {
            mode: "mode" in parsed.data ? (parsed.data.mode as "all" | "one-at-a-time" | undefined) : undefined,
          })
        : entry.steerQueue.enqueueFollowUp(parsed.data.message, actorId);
    if (!enq.ok) {
      if (enq.code === "QueueClosed") return c.json({ error: "RunNotActive" }, 404);
      if (enq.code === "QueueFull") return c.json({ error: "QueueFull", queueDepth: enq.queueDepth }, 429);
      return c.json({ error: enq.code }, 400);
    }
    return c.json({ queued: true, runId, messageId: enq.id, queueDepth: enq.queueDepth }, 202);
  };

  const handleBotControl = (kind: "steer" | "follow_up") => async (c: {
    req: { param: (name: string) => string; raw: Request };
    get: (name: "auth") => DaemonVariables["auth"];
    json: (body: unknown, status?: number) => Response;
  }) => {
    const botId = c.req.param("id");
    const runId = c.req.param("runId");
    const auth = c.get("auth");
    if (!isUnrestrictedHuman(auth)) {
      return c.json(
        { error: "SovereignGateDenied: controlling direct Bot S2 runs requires unrestricted human authority" },
        403,
      );
    }

    const bot = deps.store.bots.getBot(botId);
    if (!bot) return c.json({ error: "BotNotFound" }, 404);
    if (isBotCompartmentShredded(deps, bot)) {
      return c.json({ error: `CompartmentShredded: bot '${bot.id}' was crypto-shredded` }, 410);
    }
    if (bot.lifecycleState === "archived") {
      return c.json({ error: `BotArchived: wake bot '${bot.id}' before controlling S2 runs` }, 409);
    }

    const parsed =
      kind === "steer"
        ? await parseJsonBody(c.req.raw, S2SteerRequestBodySchema)
        : await parseJsonBody(c.req.raw, S2FollowUpRequestBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    const entry = deps.activeS2RunAborts.get(runId);
    if (
      !entry ||
      entry.spaceId !== null ||
      entry.botId !== bot.id ||
      !entry.steerQueue ||
      entry.controller.signal.aborted ||
      entry.steerQueue.isClosed()
    ) {
      return c.json({ error: "RunNotActive" }, 404);
    }

    const actorId = deriveActorId(auth);
    if (!entry.ownerActorId || entry.ownerActorId !== actorId) {
      return c.json(
        { error: "RunOwnershipMismatch: cannot inject messages into another principal's active S2 run" },
        403,
      );
    }

    const scanRes = deps.scanner.scan(parsed.data.message);
    if (!scanRes.clean) {
      deps.store.emitEvent({
        type: "secret.scan_blocked",
        spaceId: null,
        entityId: bot.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { source: `bot.s2.${kind}`, findingCount: scanRes.findings.length },
      });
      return c.json({ error: "SecretPasteBlocked", clean: false, findings: scanRes.findings }, 400);
    }

    const enq =
      kind === "steer"
        ? entry.steerQueue.enqueueSteer(parsed.data.message, actorId, {
            mode: "mode" in parsed.data ? (parsed.data.mode as "all" | "one-at-a-time" | undefined) : undefined,
          })
        : entry.steerQueue.enqueueFollowUp(parsed.data.message, actorId);
    if (!enq.ok) {
      if (enq.code === "QueueClosed") return c.json({ error: "RunNotActive" }, 404);
      if (enq.code === "QueueFull") return c.json({ error: "QueueFull", queueDepth: enq.queueDepth }, 429);
      return c.json({ error: enq.code }, 400);
    }
    return c.json({ queued: true, runId, messageId: enq.id, queueDepth: enq.queueDepth }, 202);
  };

  app.post("/api/spaces/:id/s2/runs/:runId/steer", (c) => handleSpaceControl("steer")(c));
  app.post("/api/spaces/:id/s2/runs/:runId/follow-up", (c) => handleSpaceControl("follow_up")(c));
  app.post("/api/bots/:id/s2/runs/:runId/steer", (c) => handleBotControl("steer")(c));
  app.post("/api/bots/:id/s2/runs/:runId/follow-up", (c) => handleBotControl("follow_up")(c));
}
