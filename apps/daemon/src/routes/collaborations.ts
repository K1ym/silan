import type { Hono } from "hono";
import { z } from "zod";
import { evaluateHeterogeneity } from "../../../../packages/cognition/src/index.ts";
import {
  attenuateBotCapPreset,
  attenuateBotDisclosurePolicy,
  CollaborationCreateBodySchema,
  CollaborationStepBodySchema,
  IdSchema,
  normalizeBotHarness,
} from "../../../../packages/contracts/src/index.ts";
import { isIndependentSubtaskParticipant, saveCollaborationRunBaseline } from "../runtime/collaboration-baseline.ts";
import {
  buildCollaborationSummary,
  captureCollaborationRunBasis,
  checkResumeBudgetAndRounds,
  executeCollaborationStep,
} from "../runtime/collaboration-runner.ts";
import {
  deriveActorId,
  isReservedCompartmentId,
  parseJsonBody,
  resolveAuthorizedSpaceId,
} from "./helpers.ts";
import {
  buildStaleRunBasisPayload,
  isBotCompartmentShredded,
  isCompartmentShreddedAnywhere,
  isSpaceCompartmentShredded,
  validateRunBasis,
  type RunBasisSnapshot,
} from "../runtime/basis.ts";
import type { DaemonVariables, RouteSafeDaemonDeps } from "../types.ts";

function isBundleShreddedOrPending(
  deps: RouteSafeDaemonDeps,
  spaceCompartmentId: string,
  participants: ReadonlyArray<{ botId: string; botCompartmentId: string }>,
  runBasisJson?: string,
  recipeTag?: string | null,
): boolean {
  if (isCompartmentShreddedAnywhere(deps, spaceCompartmentId)) return true;
  for (const p of participants) {
    if (isCompartmentShreddedAnywhere(deps, p.botCompartmentId)) return true;
    if (
      isIndependentSubtaskParticipant({
        recipeTag,
        spaceCompartmentId,
        participant: p,
        runBasisJson,
      })
    ) {
      continue;
    }
    const bot = deps.store.bots.getBot(p.botId);
    if (!bot || isBotCompartmentShredded(deps, bot)) return true;
  }
  if (runBasisJson) {
    try {
      const parsed = JSON.parse(runBasisJson) as { compartmentGeneration?: number };
      if (parsed.compartmentGeneration === 0) return true;
    } catch {
      return true;
    }
  }
  return false;
}

const DelegationModelRefRouteSchema = z
  .object({
    provider: z.string().trim().min(1).max(64),
    modelId: z.string().trim().min(1).max(128),
  })
  .strict();

const DelegationModelPresetRouteSchema = z
  .object({
    enabled: z.boolean().default(false),
    strongModel: DelegationModelRefRouteSchema,
    fastModel: DelegationModelRefRouteSchema,
  })
  .strict();

const RouteCollaborationStepExtrasSchema = z
  .object({
    conversationId: IdSchema.optional(),
    delegationDepth: z.number().int().min(0).max(16).optional(),
    delegationModelPreset: DelegationModelPresetRouteSchema.optional(),
    taskFanoutCount: z.number().int().min(1).max(64).optional(),
  })
  .strict();

function parseRouteCollaborationStepBody(raw: unknown):
  | {
      ok: true;
      stepBody: z.infer<typeof CollaborationStepBodySchema>;
      extras: z.infer<typeof RouteCollaborationStepExtrasSchema>;
    }
  | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "ValidationError: expected JSON object" };
  }
  const obj = raw as Record<string, unknown>;
  const { conversationId, delegationDepth, delegationModelPreset, taskFanoutCount, ...core } = obj;
  const parsedCore = CollaborationStepBodySchema.safeParse(core);
  if (!parsedCore.success) {
    return { ok: false, error: `ValidationError: ${parsedCore.error.issues[0]?.message ?? "invalid body"}` };
  }
  const parsedExtras = RouteCollaborationStepExtrasSchema.safeParse({
    ...(conversationId !== undefined ? { conversationId } : {}),
    ...(delegationDepth !== undefined ? { delegationDepth } : {}),
    ...(delegationModelPreset !== undefined ? { delegationModelPreset } : {}),
    ...(taskFanoutCount !== undefined ? { taskFanoutCount } : {}),
  });
  if (!parsedExtras.success) {
    return { ok: false, error: `ValidationError: ${parsedExtras.error.issues[0]?.message ?? "invalid delegation options"}` };
  }
  return { ok: true, stepBody: parsedCore.data, extras: parsedExtras.data };
}

export function registerCollaborationRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: RouteSafeDaemonDeps,
): void {
  const emitStepProgressWsEvent = (spaceId: string, runId: string, ev: Parameters<NonNullable<Parameters<typeof executeCollaborationStep>[0]["onEvent"]>>[0]) => {
    try {
      const stepIdx = "stepIndex" in ev && typeof ev.stepIndex === "number" ? ev.stepIndex : undefined;
      const toolNm = "toolName" in ev && typeof ev.toolName === "string" ? ev.toolName : undefined;
      const toolSt = "status" in ev && typeof ev.status === "string" ? ev.status : undefined;
      const phase = ev.type === "s2_status" ? ev.kind : undefined;
      deps.store.emitEvent({
        type: "collaboration.step_progress",
        spaceId,
        entityId: runId,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          runId,
          eventKind: ev.type,
          ...(stepIdx !== undefined ? { stepIndex: stepIdx } : {}),
          ...(toolNm ? { toolName: toolNm.slice(0, 128) } : {}),
          ...(toolSt ? { toolStatus: toolSt } : {}),
          ...(phase ? { phase } : {}),
        },
      });
    } catch {
      // non-fatal progress event
    }
  };

  app.post("/api/spaces/:id/collaborations", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: creating collaborations requires human authority" }, 403);
    }
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);

    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isReservedCompartmentId(space.compartmentId)) return c.json({ error: "ReservedCompartmentId" }, 403);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
    }
    if (space.spaceKind === "shared") {
      return c.json({ error: "SharedSpacePersonalBotBlocked: personal bot collaborations are disabled in Shared Spaces" }, 403);
    }
    if (space.lifecycleState === "archived") {
      return c.json({ error: "SpaceArchived: wake space before starting collaboration" }, 409);
    }

    const parsed = await parseJsonBody(c.req.raw, CollaborationCreateBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    const mountsByBotId = new Map(deps.store.bots.listSpaceBots(space.id).map((sb) => [sb.botId, sb]));
    const seenBotIds = new Set<string>();
    const resolvedParticipants = [];

    for (const p of parsed.data.participants) {
      if (seenBotIds.has(p.botId)) {
        return c.json({ error: `DuplicateParticipant: '${p.botId}'` }, 400);
      }
      seenBotIds.add(p.botId);
      const bot = deps.store.bots.getBot(p.botId);
      if (!bot) return c.json({ error: `BotNotFound: '${p.botId}'` }, 404);
      if (isBotCompartmentShredded(deps, bot)) {
        return c.json({ error: `CompartmentShredded: bot '${bot.id}' was crypto-shredded` }, 410);
      }
      if (bot.lifecycleState === "archived") {
        return c.json({ error: `BotArchived: '${bot.id}'` }, 409);
      }
      const mount = mountsByBotId.get(bot.id);
      if (!mount || mount.status !== "active") {
        return c.json({ error: `BotNotMountedActive: '${bot.id}' must be actively mounted in space '${space.id}'` }, 409);
      }

      const harness = normalizeBotHarness(p.harness ?? mount.harnessOverride ?? bot.defaultHarness ?? "model");
      const provider = p.provider ?? mount.providerOverride ?? bot.defaultProvider ?? deps.defaultModel?.provider ?? "openai";
      const modelId = p.modelId ?? mount.modelOverride ?? bot.defaultModel ?? deps.defaultModel?.modelId ?? "gpt-5.4";
      const capCeiling = attenuateBotCapPreset(bot.capPreset, mount.capCeiling);
      const disclosureGrant = attenuateBotDisclosurePolicy(bot.disclosurePolicy, mount.disclosureOverride);

      resolvedParticipants.push({
        botId: bot.id,
        botCompartmentId: bot.compartmentId,
        roleLabel: p.roleLabel ?? mount.roleLabel ?? bot.name,
        harness,
        provider,
        modelId,
        capCeiling,
        disclosureGrant,
      });
    }

    const hetero = evaluateHeterogeneity(resolvedParticipants, {
      requireHeterogeneous: parsed.data.requireHeterogeneous,
      allowHomogeneousOverride: parsed.data.allowHomogeneousOverride,
    });
    if (!hetero.ok) {
      return c.json(
        {
          error: hetero.errorCode,
          distinctModelPairs: hetero.distinctModelPairs,
          distinctHarnesses: hetero.distinctHarnesses,
          hint: "Pass distinct (provider, modelId)/harness participants or explicit allowHomogeneousOverride: true",
        },
        409,
      );
    }

    const runBasis = captureCollaborationRunBasis(deps, space.id, resolvedParticipants);
    let created: ReturnType<typeof deps.store.collaborations.createRun>;
    try {
      created = deps.store.collaborations.createRun({
        id: parsed.data.id,
        spaceId: space.id,
        compartmentId: space.compartmentId,
        goal: parsed.data.goal,
        recipeTag: parsed.data.recipeTag ?? null,
        initiatorActor: deriveActorId(auth),
        authorityEpoch: runBasis.authorityEpoch,
        runBasisJson: JSON.stringify(runBasis),
        requireHeterogeneous: parsed.data.requireHeterogeneous,
        allowHomogeneousOverride: parsed.data.allowHomogeneousOverride,
        maxRounds: parsed.data.maxRounds,
        maxCostUsd: parsed.data.maxCostUsd,
        participants: resolvedParticipants,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("UNIQUE")) {
        return c.json({ error: "CollaborationAlreadyExists" }, 409);
      }
      throw err;
    }

    saveCollaborationRunBaseline(deps, space, created.run.id);

    if (parsed.data.autoStart) {
      let lastAutoStartUpdateMs = 0;
      const firstStep = await executeCollaborationStep({
        deps,
        auth,
        runId: created.run.id,
        body: { synthesize: false },
        onEvent: (ev) => {
          if (ev.type === "tool_update") {
            const nowEv = deps.nowMs();
            if (nowEv - lastAutoStartUpdateMs < 250) return;
            lastAutoStartUpdateMs = nowEv;
          }
          emitStepProgressWsEvent(space.id, created.run.id, ev);
        },
      });
      if (firstStep.ok) {
        return c.json(
          { run: firstStep.run, participants: created.participants, round: firstStep.round, summary: firstStep.summary },
          201,
        );
      }
      const latest = deps.store.collaborations.getRun(created.run.id) ?? created;
      return c.json(
        {
          run: latest.run,
          participants: latest.participants,
          summary: buildCollaborationSummary(latest),
          autoStartFailed: true,
          autoStartStatus: firstStep.status,
          autoStartError: firstStep.body,
        },
        201,
      );
    }

    return c.json(
      {
        run: created.run,
        participants: created.participants,
        summary: buildCollaborationSummary(created),
      },
      201,
    );
  });

  app.get("/api/spaces/:id/collaborations", (c) => {
    const auth = c.get("auth");
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);

    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) return c.json({ collaborations: [] });

    const excluded = deps.store.collectExcludedState();
    const bundles = deps.store.collaborations.listRunsBySpace(space.id, {
      excludedBotIds: excluded.botIds,
      excludedCompartmentIds: excluded.compartmentIds,
    });
    const visible = bundles.filter(
      (b) => !isBundleShreddedOrPending(deps, b.run.compartmentId, b.participants, b.runBasisJson, b.run.recipeTag),
    );
    return c.json({
      collaborations: visible.map((b) => ({
        run: b.run,
        participants: b.participants,
        summary: buildCollaborationSummary(b),
      })),
    });
  });

  app.get("/api/collaborations/:runId", (c) => {
    const auth = c.get("auth");
    const runId = c.req.param("runId");
    const bundle = deps.store.collaborations.getRun(runId);
    if (!bundle) return c.json({ error: "CollaborationRunNotFound" }, 404);
    const scope = resolveAuthorizedSpaceId(auth, bundle.run.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);

    if (isBundleShreddedOrPending(deps, bundle.run.compartmentId, bundle.participants, bundle.runBasisJson, bundle.run.recipeTag)) {
      return c.json({ error: "CompartmentShredded" }, 410);
    }
    return c.json({
      run: bundle.run,
      participants: bundle.participants,
      rounds: bundle.rounds,
      seenEvidenceDigests: [...bundle.seenDigests],
      summary: buildCollaborationSummary(bundle),
    });
  });

  app.post("/api/collaborations/:runId/step", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: stepping collaboration requires human authority" }, 403);
    }
    const runId = c.req.param("runId");
    const existing = deps.store.collaborations.getRun(runId);
    if (!existing) return c.json({ error: "CollaborationRunNotFound" }, 404);
    const scope = resolveAuthorizedSpaceId(auth, existing.run.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (isBundleShreddedOrPending(deps, existing.run.compartmentId, existing.participants, existing.runBasisJson, existing.run.recipeTag)) {
      return c.json({ error: "CompartmentShredded" }, 410);
    }

    const rawText = await c.req.text();
    let bodyObj: unknown = {};
    if (rawText.trim()) {
      try {
        bodyObj = JSON.parse(rawText);
      } catch {
        return c.json({ error: "InvalidJsonBody" }, 400);
      }
    }
    const parsed = parseRouteCollaborationStepBody(bodyObj);
    if (!parsed.ok) {
      return c.json({ error: parsed.error }, 400);
    }

    const events: unknown[] = [];
    let lastStepUpdateMs = 0;
    const res = await executeCollaborationStep({
      deps,
      auth,
      runId,
      body: parsed.stepBody,
      conversationId: parsed.extras.conversationId,
      delegationDepth: parsed.extras.delegationDepth,
      delegationModelPreset: parsed.extras.delegationModelPreset,
      taskFanoutCount: parsed.extras.taskFanoutCount,
      onEvent: (ev) => {
        events.push(ev);
        if (ev.type === "tool_update") {
          const nowEv = deps.nowMs();
          if (nowEv - lastStepUpdateMs < 250) return;
          lastStepUpdateMs = nowEv;
        }
        emitStepProgressWsEvent(existing.run.spaceId, runId, ev);
      },
    });
    if (!res.ok) return c.json(res.body, res.status);
    return c.json({
      run: res.run,
      round: res.round,
      summary: res.summary,
      ...(res.delegationReturn ? { delegationReturn: res.delegationReturn } : {}),
      events,
    });
  });

  app.post("/api/collaborations/:runId/run", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: running collaboration requires human authority" }, 403);
    }
    const runId = c.req.param("runId");
    const existing = deps.store.collaborations.getRun(runId);
    if (!existing) return c.json({ error: "CollaborationRunNotFound" }, 404);
    const scope = resolveAuthorizedSpaceId(auth, existing.run.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (isBundleShreddedOrPending(deps, existing.run.compartmentId, existing.participants, existing.runBasisJson, existing.run.recipeTag)) {
      return c.json({ error: "CompartmentShredded" }, 410);
    }

    let runExtras: z.infer<typeof RouteCollaborationStepExtrasSchema> = {};
    const rawRunBody = await c.req.text();
    if (rawRunBody.trim()) {
      let parsedRaw: unknown;
      try {
        parsedRaw = JSON.parse(rawRunBody);
      } catch {
        return c.json({ error: "InvalidJsonBody" }, 400);
      }
      const checked = RouteCollaborationStepExtrasSchema.safeParse(parsedRaw);
      if (!checked.success) {
        return c.json({ error: `ValidationError: ${checked.error.issues[0]?.message ?? "invalid body"}` }, 400);
      }
      runExtras = checked.data;
    }

    const enc = new TextEncoder();
    const reqSignal = c.req.raw.signal;
    let disconnected = false;
    let closed = false;
    const abortInflight = (reason: string) => {
      disconnected = true;
      const active = deps.activeCollaborationAborts.get(runId);
      if (active && !active.controller.signal.aborted) {
        active.controller.abort(new Error(reason));
      }
    };
    const onReqAbort = () => abortInflight("CollaborationSseClientDisconnected");
    if (reqSignal.aborted) abortInflight("CollaborationSseClientDisconnected");
    else reqSignal.addEventListener("abort", onReqAbort, { once: true });

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const safeSend = (event: string, data: unknown) => {
          if (closed || disconnected) return;
          try {
            controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
          } catch {
            closed = true;
            abortInflight("CollaborationSseEnqueueClosed");
          }
        };
        const safeClose = () => {
          if (closed) return;
          closed = true;
          try { controller.close(); } catch { /* stream already closed/cancelled */ }
        };
        try {
          for (let i = 0; i < existing.run.maxRounds; i++) {
            if (disconnected || reqSignal.aborted) break;
            const cur = deps.store.collaborations.getRun(runId);
            if (!cur || (cur.run.status !== "planned" && cur.run.status !== "running")) break;
            let lastRunUpdateMs = 0;
            const res = await executeCollaborationStep({
              deps,
              auth,
              runId,
              body: { synthesize: false },
              conversationId: runExtras.conversationId,
              delegationDepth: runExtras.delegationDepth,
              delegationModelPreset: runExtras.delegationModelPreset,
              taskFanoutCount: runExtras.taskFanoutCount,
              onEvent: (ev) => {
                safeSend("executor", ev);
                if (ev.type === "tool_update") {
                  const nowEv = deps.nowMs();
                  if (nowEv - lastRunUpdateMs < 250) return;
                  lastRunUpdateMs = nowEv;
                }
                emitStepProgressWsEvent(existing.run.spaceId, runId, ev);
              },
            });
            if (disconnected || reqSignal.aborted) break;
            if (!res.ok) {
              safeSend("error", { status: res.status, ...res.body });
              break;
            }
            safeSend("round", { round: res.round, run: res.run, summary: res.summary });
            if (res.run.status !== "running") break;
          }
          if (!disconnected && !reqSignal.aborted) {
            const finalBundle = deps.store.collaborations.getRun(runId);
            if (finalBundle) safeSend("done", { run: finalBundle.run, summary: buildCollaborationSummary(finalBundle) });
          }
        } finally {
          reqSignal.removeEventListener("abort", onReqAbort);
          safeClose();
        }
      },
      cancel() {
        closed = true;
        abortInflight("CollaborationSseStreamCancelled");
      },
    });
    return new Response(stream, {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        connection: "keep-alive",
      },
    });
  });

  app.post("/api/collaborations/:runId/resume", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: resuming collaboration requires human authority" }, 403);
    }
    const runId = c.req.param("runId");
    const bundle = deps.store.collaborations.getRun(runId);
    if (!bundle) return c.json({ error: "CollaborationRunNotFound" }, 404);
    const scope = resolveAuthorizedSpaceId(auth, bundle.run.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);

    if (isBundleShreddedOrPending(deps, bundle.run.compartmentId, bundle.participants, bundle.runBasisJson, bundle.run.recipeTag)) {
      return c.json({ error: "CompartmentShredded" }, 410);
    }

    let runBasis: RunBasisSnapshot;
    try {
      runBasis = JSON.parse(bundle.runBasisJson) as RunBasisSnapshot;
    } catch {
      return c.json({ error: "CompartmentShredded" }, 410);
    }

    // Gate 1: Authority & Lifecycle Re-Verification
    const basisCheck = validateRunBasis(deps, runBasis);
    if (!basisCheck.ok) {
      if (basisCheck.compartmentShredded) {
        return c.json({ error: "CompartmentShredded", reason: basisCheck.reason }, 410);
      }
      deps.store.collaborations.transitionStatus({
        runId,
        expectedStatuses: ["paused_recoverable", "planned", "running"],
        nextStatus: "revoked_by_epoch",
        authorityEpoch: basisCheck.currentAuthorityEpoch,
        eventType: "collaboration.revoked",
        eventPayload: { reason: basisCheck.reason },
      });
      return c.json(buildStaleRunBasisPayload(runBasis, basisCheck), 409);
    }

    if (bundle.run.status !== "paused_recoverable") {
      return c.json({ error: `CollaborationNotPausedRecoverable: status=${bundle.run.status}` }, 409);
    }

    // Gate 2: Remaining Rounds, Run Budget, Live Daily Spend & Ring-0 ResourceSnapshot Re-Verification
    const budgetCheck = checkResumeBudgetAndRounds(deps, bundle.run);
    if (!budgetCheck.ok) {
      const nextStatus = budgetCheck.reason === "MaxRoundsReached" ? "converged" : "budget_exhausted";
      const transitioned = deps.store.collaborations.transitionStatus({
        runId,
        expectedStatuses: ["paused_recoverable"],
        nextStatus,
        authorityEpoch: basisCheck.currentAuthorityEpoch,
      });
      return c.json(
        { error: budgetCheck.reason, status: transitioned?.status ?? nextStatus },
        budgetCheck.reason === "MaxRoundsReached" ? 409 : 402,
      );
    }

    const resumed = deps.store.collaborations.transitionStatus({
      runId,
      expectedStatuses: ["paused_recoverable"],
      nextStatus: "running",
      authorityEpoch: basisCheck.currentAuthorityEpoch,
      eventType: "collaboration.resumed",
      eventPayload: { resumedFromRound: bundle.run.currentRound },
    });
    if (!resumed) return c.json({ error: "CollaborationResumeConflict" }, 409);

    const updated = deps.store.collaborations.getRun(runId)!;
    return c.json({ run: resumed, summary: buildCollaborationSummary(updated) });
  });

  app.post("/api/collaborations/:runId/cancel", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: cancelling collaboration requires human authority" }, 403);
    }
    const runId = c.req.param("runId");
    const bundle = deps.store.collaborations.getRun(runId);
    if (!bundle) return c.json({ error: "CollaborationRunNotFound" }, 404);
    const scope = resolveAuthorizedSpaceId(auth, bundle.run.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);

    if (isBundleShreddedOrPending(deps, bundle.run.compartmentId, bundle.participants, bundle.runBasisJson, bundle.run.recipeTag)) {
      return c.json({ error: "CompartmentShredded" }, 410);
    }

    const active = deps.activeCollaborationAborts.get(runId);
    if (active && !active.controller.signal.aborted) {
      active.controller.abort(new Error("CollaborationCancelledByHuman"));
    }

    const cancelled = deps.store.collaborations.transitionStatus({
      runId,
      expectedStatuses: ["planned", "running", "paused_recoverable"],
      nextStatus: "cancelled",
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      eventType: "collaboration.cancelled",
      eventPayload: { cancelledBy: deriveActorId(auth) },
    });
    if (!cancelled) {
      return c.json({ error: `CollaborationNotCancellable: status=${bundle.run.status}` }, 409);
    }
    const updated = deps.store.collaborations.getRun(runId)!;
    return c.json({ run: cancelled, summary: buildCollaborationSummary(updated) });
  });
}
