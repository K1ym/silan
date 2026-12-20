import crypto from "node:crypto";
import type { Hono } from "hono";
import { PlanStoreError } from "../../../packages/cognition/src/index.ts";
import {
  CreatePlanRunInputSchema,
  DispatchPlanStepInputSchema,
  FalsifyPlanAssumptionInputSchema,
  RegroundPlanInputSchema,
  ReplanInputSchema,
  VerifyPlanStepInputSchema,
} from "../../../packages/contracts/src/index.ts";
import type { CapToken, Microkernel } from "../../../packages/kernel/src/index.ts";
import { handleTighten } from "../../../packages/vm/src/index.ts";
import { parseJsonBody, resolveAuthorizedSpaceId } from "./route-helpers.ts";
import { resolveRing0EffectOwnerSpace } from "./routes-effects.ts";
import {
  buildStaleRunBasisPayload,
  captureRunBasis,
  isBotCompartmentShredded,
  isCompartmentShreddedAnywhere,
  isSpaceCompartmentShredded,
  validateRunBasis,
  type RunBasisSnapshot,
} from "./runtime-basis.ts";
import type { DaemonRouterDeps, DaemonVariables } from "./types.ts";

/** Per-run single-flight mutex serializing mutations on a plan run. */
const runLocks = new Map<string, Promise<void>>();

async function withPlanRunMutex<T>(runId: string, fn: () => Promise<T> | T): Promise<T> {
  const prev = runLocks.get(runId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((res) => { release = res; });
  runLocks.set(runId, prev.then(() => current));
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (runLocks.get(runId) === current) runLocks.delete(runId);
  }
}

/**
 * Cancels every Ring-0 effect in `'Prepared'` OR `'Authorized'` (`request_out === 0`) state (`D-NB2`),
 * strictly asserting `owningSpaceId === spaceId` before touching Ring-0 or emitting `effect.cancelled`.
 */
export function cancelPreDispatchEffects(
  deps: Pick<DaemonRouterDeps, "kernel" | "store" | "dataDir">,
  spaceId: string,
  effectIds: readonly string[],
): string[] {
  const cancelled: string[] = [];
  const epoch = deps.kernel.getAuthorityEpoch();
  for (const effId of new Set(effectIds)) {
    const owner = resolveRing0EffectOwnerSpace(deps, effId);
    if (!owner.exists || owner.owningSpaceId !== spaceId) continue;
    const eff = deps.kernel.getEffect(effId);
    if (!eff) continue;
    const isCancellable = eff.state === "Prepared" || (eff.state === "Authorized" && Number(eff.request_out) === 0);
    if (!isCancellable) continue;
    try {
      const res = deps.kernel.cancelEffect(effId);
      if (res.released) {
        cancelled.push(effId);
        deps.store.emitEvent({
          type: "effect.cancelled",
          spaceId,
          entityId: effId,
          authorityEpoch: epoch,
          payload: { released: res.released, state: res.state, reason: "plan_invalidated_or_epoch_flip" },
        });
      }
    } catch {
      // Ignore already-settled effects
    }
  }
  return cancelled;
}

export function pausePlansOnAuthorityFlip(
  deps: Pick<DaemonRouterDeps, "kernel" | "store" | "planStore" | "dataDir">,
  spaceId: string,
  newEpoch: number,
): { pausedRunIds: string[]; cancelledEffectIds: string[] } {
  const { pausedRunIds, cancellableEffectIds } = deps.planStore.pauseActiveRunsForSpace(spaceId);
  const cancelledEffectIds = cancelPreDispatchEffects(deps, spaceId, cancellableEffectIds);
  for (const runId of pausedRunIds) {
    deps.store.emitEvent({
      type: "plan.paused_epoch_flip",
      spaceId,
      entityId: runId,
      authorityEpoch: newEpoch,
      payload: { runId, authorityEpoch: newEpoch, cancelledEffectIds },
    });
  }
  return { pausedRunIds, cancelledEffectIds };
}

function isPlanBundleShredded(deps: DaemonRouterDeps, spaceId: string, stepBotCompartments: readonly (string | null)[]): boolean {
  const space = deps.store.getSpace(spaceId);
  if (!space || isSpaceCompartmentShredded(deps, space)) return true;
  for (const botCmp of stepBotCompartments) {
    if (botCmp && isCompartmentShreddedAnywhere(deps, botCmp)) return true;
  }
  return false;
}

function validateOwnedEffectIds(
  deps: DaemonRouterDeps,
  spaceId: string,
  effectIds: readonly (string | undefined)[],
): { ok: true } | { ok: false; status: 403 | 404; error: string } {
  for (const effId of effectIds) {
    if (!effId) continue;
    const owner = resolveRing0EffectOwnerSpace(deps, effId);
    if (!owner.exists) return { ok: false, status: 404, error: `EffectNotFound: '${effId}'` };
    if (owner.owningSpaceId !== spaceId) {
      return { ok: false, status: 403, error: `CrossSpaceEffectDenied: effect '${effId}' does not belong to space '${spaceId}'` };
    }
  }
  return { ok: true };
}

function validateOwnedSpaceGovernanceRefs(
  deps: DaemonRouterDeps,
  spaceId: string,
  mandateIds: readonly (string | undefined)[],
  deliberationIds: readonly (string | undefined)[],
): { ok: true } | { ok: false; status: 403 | 404; error: string } {
  for (const mId of mandateIds) {
    if (!mId) continue;
    const m = deps.store.getMandate(mId);
    if (!m) return { ok: false, status: 404, error: `MandateNotFound: '${mId}'` };
    if (m.spaceId !== spaceId) {
      return { ok: false, status: 403, error: `CrossSpaceLinkDenied: mandate '${mId}' does not belong to space '${spaceId}'` };
    }
  }
  for (const dId of deliberationIds) {
    if (!dId) continue;
    const d = deps.store.getDeliberation(dId);
    if (!d) return { ok: false, status: 404, error: `DeliberationNotFound: '${dId}'` };
    if (d.spaceId !== spaceId) {
      return { ok: false, status: 403, error: `CrossSpaceLinkDenied: deliberation '${dId}' does not belong to space '${spaceId}'` };
    }
  }
  return { ok: true };
}

function mapPlanError(err: unknown): { status: 400 | 404 | 409; error: string } {
  if (err instanceof PlanStoreError) {
    if (err.code === "PlanNotFound" || err.code === "PlanStepNotFound" || err.code === "PlanAssumptionNotFound") {
      return { status: 404, error: err.message };
    }
    if (err.code === "PlanCycleDetected" || err.code === "PlanReferenceError") {
      return { status: 400, error: err.message };
    }
    return { status: 409, error: err.message };
  }
  return { status: 400, error: err instanceof Error ? err.message : "PlanOperationFailed" };
}

function mintPlanBaseCap(
  kernel: Microkernel,
  spaceId: string,
  compartmentId: string,
  runId: string,
  issuedEpoch: number,
): CapToken {
  const nowBoot = kernel.clock.bootNowMs();
  const expiresBoot = nowBoot + 30 * 60_000;
  return {
    id: `cap_plan_${runId}_e${issuedEpoch}`,
    issuer: "human-port",
    subject: "daemon-port",
    compartment: compartmentId,
    issuedEpoch,
    execExpiresBootMs: expiresBoot,
    kekExpiresBootMs: expiresBoot,
    worldScope: "real",
    maxDisclosureBits: 0,
    allowedActions: [
      { right: "ReadPlain", target: spaceId, purpose: "plan_execution", worldScope: "real" },
      { right: "Propose", target: spaceId, purpose: "plan_execution", worldScope: "real" },
      { right: "Commit", target: spaceId, purpose: "plan_execution", worldScope: "real" },
    ],
  };
}

export function registerPlanRoutes(app: Hono<{ Variables: DaemonVariables }>, deps: DaemonRouterDeps): void {
  app.post("/api/spaces/:id/plans", async (c) => {
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
    }

    const parsed = await parseJsonBody(c.req.raw, CreatePlanRunInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    const govCheck = validateOwnedSpaceGovernanceRefs(
      deps,
      space.id,
      [...parsed.data.mandateIds, ...parsed.data.assumptions.map((a) => a.linkedMandateId)],
      [...parsed.data.deliberationIds, ...parsed.data.assumptions.map((a) => a.linkedDeliberationId)],
    );
    if (!govCheck.ok) return c.json({ error: govCheck.error }, govCheck.status);

    const effCheck = validateOwnedEffectIds(deps, space.id, parsed.data.steps.map((s) => s.kernelEffectId));
    if (!effCheck.ok) return c.json({ error: effCheck.error }, effCheck.status);

    const botCompartments = new Map<string, string>();
    for (const step of parsed.data.steps) {
      if (!step.botId) continue;
      const bot = deps.store.bots.getBot(step.botId);
      if (!bot) return c.json({ error: `BotNotFound: '${step.botId}'` }, 404);
      if (isBotCompartmentShredded(deps, bot)) {
        return c.json({ error: `CompartmentShredded: bot '${bot.id}' was crypto-shredded` }, 410);
      }
      botCompartments.set(bot.id, bot.compartmentId);
    }

    const basis = captureRunBasis(deps, space);
    try {
      const bundle = deps.planStore.createPlanRun({
        spaceId: space.id,
        compartmentId: space.compartmentId,
        authorityEpoch: basis.authorityEpoch,
        runBasisJson: JSON.stringify(basis),
        input: parsed.data,
        botCompartments,
      });
      deps.store.emitEvent({
        type: "plan.created",
        spaceId: space.id,
        entityId: bundle.run.id,
        authorityEpoch: basis.authorityEpoch,
        payload: { runId: bundle.run.id, stepCount: bundle.steps.length, assumptionCount: bundle.assumptions.length },
      });
      return c.json(bundle, 201);
    } catch (err) {
      const mapped = mapPlanError(err);
      return c.json({ error: mapped.error }, mapped.status);
    }
  });

  app.get("/api/spaces/:id/plans", (c) => {
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    if (isSpaceCompartmentShredded(deps, space)) {
      return c.json({ error: `CompartmentShredded: space '${space.id}' was crypto-shredded` }, 410);
    }
    const plans = deps.planStore.listPlanRuns(space.id).filter((run) => {
      const b = deps.planStore.getPlanRunBundle(run.id);
      return b ? !isPlanBundleShredded(deps, space.id, b.steps.map((s) => s.botCompartmentId)) : false;
    });
    return c.json({ plans });
  });

  app.get("/api/plans/:runId", (c) => {
    const bundle = deps.planStore.getPlanRunBundle(c.req.param("runId"));
    if (!bundle) return c.json({ error: "PlanNotFound" }, 404);
    const scope = resolveAuthorizedSpaceId(c.get("auth"), bundle.run.spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    if (isPlanBundleShredded(deps, bundle.run.spaceId, bundle.steps.map((s) => s.botCompartmentId))) {
      return c.json({ error: "CompartmentShredded: plan compartment was crypto-shredded" }, 410);
    }
    return c.json(bundle);
  });

  app.post("/api/plans/:runId/steps/:stepId/dispatch", async (c) => {
    const runId = c.req.param("runId");
    const stepId = c.req.param("stepId");
    const parsed = await parseJsonBody(c.req.raw, DispatchPlanStepInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    return withPlanRunMutex(runId, () => {
      const bundle = deps.planStore.getPlanRunBundle(runId);
      if (!bundle) return c.json({ error: "PlanNotFound" }, 404);
      const scope = resolveAuthorizedSpaceId(c.get("auth"), bundle.run.spaceId);
      if (!scope.ok) return c.json({ error: scope.error }, scope.status);
      if (isPlanBundleShredded(deps, bundle.run.spaceId, bundle.steps.map((s) => s.botCompartmentId))) {
        return c.json({ error: "CompartmentShredded" }, 410);
      }

      const effCheck = validateOwnedEffectIds(deps, bundle.run.spaceId, [parsed.data.kernelEffectId]);
      if (!effCheck.ok) return c.json({ error: effCheck.error }, effCheck.status);

      const basis = JSON.parse(bundle.run.runBasisJson) as RunBasisSnapshot;
      const check = validateRunBasis(deps, basis);
      if (!check.ok || deps.kernel.getAuthorityEpoch() !== bundle.run.authorityEpoch) {
        if (!check.ok && check.compartmentShredded) return c.json({ error: "CompartmentShredded" }, 410);
        const failCheck = check.ok
          ? { ok: false as const, reason: "authority_epoch_advanced" as const, compartmentShredded: false, currentAuthorityEpoch: deps.kernel.getAuthorityEpoch() }
          : check;
        return c.json(buildStaleRunBasisPayload(basis, failCheck), 409);
      }

      try {
        const step = deps.planStore.dispatchStepCas(runId, stepId, parsed.data);
        return c.json({ step });
      } catch (err) {
        const mapped = mapPlanError(err);
        return c.json({ error: mapped.error }, mapped.status);
      }
    });
  });

  app.post("/api/plans/:runId/steps/:stepId/verify", async (c) => {
    const runId = c.req.param("runId");
    const stepId = c.req.param("stepId");
    const parsed = await parseJsonBody(c.req.raw, VerifyPlanStepInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    return withPlanRunMutex(runId, () => {
      const bundle = deps.planStore.getPlanRunBundle(runId);
      if (!bundle) return c.json({ error: "PlanNotFound" }, 404);
      const scope = resolveAuthorizedSpaceId(c.get("auth"), bundle.run.spaceId);
      if (!scope.ok) return c.json({ error: scope.error }, scope.status);
      if (isPlanBundleShredded(deps, bundle.run.spaceId, bundle.steps.map((s) => s.botCompartmentId))) {
        return c.json({ error: "CompartmentShredded" }, 410);
      }

      const effCheck = validateOwnedEffectIds(deps, bundle.run.spaceId, [parsed.data.kernelEffectId]);
      if (!effCheck.ok) return c.json({ error: effCheck.error }, effCheck.status);

      const basis = JSON.parse(bundle.run.runBasisJson) as RunBasisSnapshot;
      const check = validateRunBasis(deps, basis);
      if (!check.ok || deps.kernel.getAuthorityEpoch() !== bundle.run.authorityEpoch) {
        if (!check.ok && check.compartmentShredded) return c.json({ error: "CompartmentShredded" }, 410);
        const failCheck = check.ok
          ? { ok: false as const, reason: "authority_epoch_advanced" as const, compartmentShredded: false, currentAuthorityEpoch: deps.kernel.getAuthorityEpoch() }
          : check;
        return c.json(buildStaleRunBasisPayload(basis, failCheck), 409);
      }

      try {
        const res = deps.planStore.verifyStep(runId, stepId, parsed.data);
        deps.store.emitEvent({
          type: "plan.step_verified",
          spaceId: bundle.run.spaceId,
          entityId: res.step.id,
          authorityEpoch: deps.kernel.getAuthorityEpoch(),
          payload: { runId, stepId: res.step.id, executionCount: res.step.executionCount, promotedStepIds: res.promotedStepIds, runStatus: res.runStatus },
        });
        return c.json(res);
      } catch (err) {
        const mapped = mapPlanError(err);
        return c.json({ error: mapped.error }, mapped.status);
      }
    });
  });

  app.post("/api/plans/:runId/assumptions/:assumptionId/falsify", async (c) => {
    const runId = c.req.param("runId");
    const assumptionId = c.req.param("assumptionId");
    const parsed = await parseJsonBody(c.req.raw, FalsifyPlanAssumptionInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    return withPlanRunMutex(runId, () => {
      const bundle = deps.planStore.getPlanRunBundle(runId);
      if (!bundle) return c.json({ error: "PlanNotFound" }, 404);
      const scope = resolveAuthorizedSpaceId(c.get("auth"), bundle.run.spaceId);
      if (!scope.ok) return c.json({ error: scope.error }, scope.status);
      if (isPlanBundleShredded(deps, bundle.run.spaceId, bundle.steps.map((s) => s.botCompartmentId))) {
        return c.json({ error: "CompartmentShredded" }, 410);
      }

      try {
        const res = deps.planStore.falsifyAssumption(runId, assumptionId, parsed.data);
        const cancelledEffectIds = cancelPreDispatchEffects(deps, bundle.run.spaceId, res.closure.cancellableEffectIds);
        const epoch = deps.kernel.getAuthorityEpoch();
        deps.store.emitEvent({
          type: "plan.assumption_falsified",
          spaceId: bundle.run.spaceId,
          entityId: runId,
          authorityEpoch: epoch,
          payload: {
            runId,
            assumptionId,
            mode: res.closure.mode,
            affectedStepIds: res.closure.affectedStepIds,
            committedIrreversibleIds: res.closure.committedIrreversibleIds,
            cancelledEffectIds,
          },
        });
        if (res.assumption.linkedDeliberationId) {
          deps.store.emitEvent({
            type: "plan.deliberation_flip_candidate",
            spaceId: bundle.run.spaceId,
            entityId: res.assumption.linkedDeliberationId,
            authorityEpoch: epoch,
            payload: { runId, assumptionId, deliberationId: res.assumption.linkedDeliberationId, reason: parsed.data.reason },
          });
        }
        return c.json({ ...res, cancelledEffectIds });
      } catch (err) {
        const mapped = mapPlanError(err);
        return c.json({ error: mapped.error }, mapped.status);
      }
    });
  });

  app.post("/api/plans/:runId/replan", async (c) => {
    const runId = c.req.param("runId");
    const parsed = await parseJsonBody(c.req.raw, ReplanInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    return withPlanRunMutex(runId, () => {
      const bundle = deps.planStore.getPlanRunBundle(runId);
      if (!bundle) return c.json({ error: "PlanNotFound" }, 404);
      const scope = resolveAuthorizedSpaceId(c.get("auth"), bundle.run.spaceId);
      if (!scope.ok) return c.json({ error: scope.error }, scope.status);
      if (isPlanBundleShredded(deps, bundle.run.spaceId, bundle.steps.map((s) => s.botCompartmentId))) {
        return c.json({ error: "CompartmentShredded" }, 410);
      }

      const basis = JSON.parse(bundle.run.runBasisJson) as RunBasisSnapshot;
      const check = validateRunBasis(deps, basis);
      if (!check.ok || deps.kernel.getAuthorityEpoch() !== bundle.run.authorityEpoch) {
        if (!check.ok && check.compartmentShredded) return c.json({ error: "CompartmentShredded" }, 410);
        const failCheck = check.ok
          ? { ok: false as const, reason: "authority_epoch_advanced" as const, compartmentShredded: false, currentAuthorityEpoch: deps.kernel.getAuthorityEpoch() }
          : check;
        return c.json(buildStaleRunBasisPayload(basis, failCheck), 409);
      }

      const govCheck = validateOwnedSpaceGovernanceRefs(
        deps,
        bundle.run.spaceId,
        parsed.data.newAssumptions.map((a) => a.linkedMandateId),
        parsed.data.newAssumptions.map((a) => a.linkedDeliberationId),
      );
      if (!govCheck.ok) return c.json({ error: govCheck.error }, govCheck.status);

      const botCompartments = new Map<string, string>();
      for (const s of parsed.data.replacementSteps) {
        if (!s.botId) continue;
        const bot = deps.store.bots.getBot(s.botId);
        if (!bot) return c.json({ error: `BotNotFound: '${s.botId}'` }, 404);
        if (isBotCompartmentShredded(deps, bot)) return c.json({ error: "CompartmentShredded" }, 410);
        botCompartments.set(bot.id, bot.compartmentId);
      }

      try {
        const updated = deps.planStore.replan(runId, parsed.data, deps.kernel.getAuthorityEpoch(), botCompartments);
        deps.store.emitEvent({
          type: "plan.replanned",
          spaceId: bundle.run.spaceId,
          entityId: runId,
          authorityEpoch: deps.kernel.getAuthorityEpoch(),
          payload: { runId, replanCount: updated.run.replanCount, replacementStepIds: parsed.data.replacementSteps.map((s) => s.id) },
        });
        return c.json(updated);
      } catch (err) {
        const mapped = mapPlanError(err);
        return c.json({ error: mapped.error }, mapped.status);
      }
    });
  });

  app.post("/api/plans/:runId/reground", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: plan re-grounding requires human authority" }, 403);
    }
    const runId = c.req.param("runId");
    const parsed = await parseJsonBody(c.req.raw, RegroundPlanInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    return withPlanRunMutex(runId, async () => {
      const bundle = deps.planStore.getPlanRunBundle(runId);
      if (!bundle) return c.json({ error: "PlanNotFound" }, 404);
      const scope = resolveAuthorizedSpaceId(auth, bundle.run.spaceId);
      if (!scope.ok) return c.json({ error: scope.error }, scope.status);
      const space = deps.store.getSpace(bundle.run.spaceId);
      if (!space || isPlanBundleShredded(deps, bundle.run.spaceId, bundle.steps.map((s) => s.botCompartmentId))) {
        return c.json({ error: "CompartmentShredded" }, 410);
      }
      if (bundle.run.status === "hysteresis_blocked" && !parsed.data.confirmCompensatingAction) {
        return c.json({ error: "HysteresisConfirmRequired: confirmCompensatingAction=true required for committed irreversible step" }, 409);
      }

      const currentEpoch = deps.kernel.getAuthorityEpoch();
      const baseCap = mintPlanBaseCap(deps.kernel, space.id, space.compartmentId, runId, currentEpoch);
      const tightenedSpec: Omit<CapToken, "parentId"> = {
        ...baseCap,
        id: `cap_plan_reground_${runId}_${crypto.randomUUID().slice(0, 8)}`,
        allowedActions: baseCap.allowedActions.filter((a) => a.right === "ReadPlain" || a.right === "Propose"),
      };
      const vmOut = await handleTighten(tightenedSpec, async (vmCtx) => {
        const nextBasis = captureRunBasis(deps, space);
        const run = deps.planStore.regroundRun(runId, nextBasis.authorityEpoch, JSON.stringify(nextBasis));
        return { value: { run, tightenedCapId: vmCtx.cap.id, authorityEpoch: nextBasis.authorityEpoch }, taint: vmCtx.pcTaint };
      })({
        kernel: deps.kernel,
        cap: baseCap,
        pcTaint: "L_public",
        rootFuelRemaining: { value: 16 },
        lowEvents: [],
        allEvents: [],
        cancelled: { value: false },
        dispatchedEffectIds: [],
      });

      return c.json(vmOut.value);
    });
  });
}
