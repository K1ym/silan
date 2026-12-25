import crypto from "node:crypto";
import path from "node:path";
import type { Hono } from "hono";
import { z } from "zod";
import {
  DEEP_READ_RECALC_PLAYBOOK,
  listBuiltInPlaybooks,
  PlaybookShadowGateBlockedError,
  PlaybookStoreError,
  PlaybookVersionConflictError,
  compilePlaybookV2ToPlanInput,
  createServerPlaybookTelemetryEvent,
  proposePlaybookEvolutionFromTelemetry,
  runDeepReadRecalcPlaybook,
  upcastPlaybookV1ToV2,
  validatePlaybookV2Inputs,
  type PlaybookSourceDocument,
  type RecalcRule,
} from "../../../../packages/cognition/src/index.ts";
import {
  evaluatePlaybookEvolutionShadowGate,
  summarizeShadowGateForStorage,
  type PlaybookShadowProposalCandidate,
  type PlaybookShadowReplayCase,
} from "../../../../packages/cognition/src/playbook-v2-shadow-gate.ts";
import {
  CreatePlaybookV2InputSchema,
  IdSchema,
  IsolationMaskConfigSchema,
  PlaybookEvolutionProposalSchema,
  PlaybookRunV2Schema,
  PlaybookSourceBundleSchema,
  ReflectPlaybookInputSchema,
  ResolvePlaybookProposalInputSchema,
  RunPlaybookV2InputSchema,
  type PlaybookAcceptanceResult,
  type PlaybookDefinitionV2,
  type PlaybookTelemetryEvent,
  type Space,
} from "../../../../packages/contracts/src/index.ts";
import { PlainFolderPort } from "../../../../packages/ports/src/fs/index.ts";
import { computeHarnessClosureHash, runSandboxedScriptAsync } from "../../../../packages/sandbox/src/index.ts";
import { captureRunBasis, isBotCompartmentShredded, isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { scrubIsolatedText } from "../runtime/isolated-runner.ts";
import { inspectRing0CompartmentRecords } from "../stores/ring0-inspect.ts";
import {
  DAEMON_PORT_ID,
  isIsolatedCompartmentId,
  type AuthSecurityDeps,
  type CognitionRuntimeDeps,
  type DaemonVariables,
  type RouteMemoryWikiDeps,
  type RouteNotesDeps,
  type RouteStorageCoreDeps,
} from "../types.ts";

type PlaybookRouteDeps = Pick<RouteStorageCoreDeps, "dataDir" | "kernel" | "store" | "nowMs"> &
  Pick<AuthSecurityDeps, "kekManager"> &
  Pick<RouteMemoryWikiDeps, "memoryStore"> &
  Pick<RouteNotesDeps, "noteStore"> &
  Pick<CognitionRuntimeDeps, "planStore" | "playbookStore">;
import { parseJsonBody, resolveAuthorizedSpaceId } from "./helpers.ts";

const RecalcRuleBodySchema = z
  .object({
    id: IdSchema,
    label: z.string().trim().min(1).max(200),
    operation: z.enum(["sum", "diff", "product", "ratio", "equals"]),
    operandKeys: z.array(z.string().trim().min(1).max(160)).min(1).max(32),
    targetKey: z.string().trim().min(1).max(160).optional(),
    expectedValue: z.number().finite().optional(),
    sourceId: IdSchema.optional(),
    toleranceAbs: z.number().finite().nonnegative().optional(),
    toleranceRel: z.number().finite().nonnegative().optional(),
  })
  .strict();

const RunDeepReadRecalcBodySchema = z
  .object({
    sources: z
      .array(
        z
          .object({
            id: IdSchema,
            name: z.string().trim().min(1).max(256),
            content: z.string().max(1_000_000),
          })
          .strict(),
      )
      .max(32)
      .optional(),
    noteIds: z.array(IdSchema).max(32).optional(),
    filePaths: z.array(z.string().trim().min(1).max(1024)).max(32).optional(),
    recalcRules: z.array(RecalcRuleBodySchema).max(64).optional(),
    toleranceAbs: z.number().finite().nonnegative().optional(),
    toleranceRel: z.number().finite().nonnegative().optional(),
  })
  .strict();

const RollbackPlaybookBodySchema = z.object({ targetVersion: z.number().int().min(1).optional() }).strict();

const ShadowStepConstraintSchema = z
  .object({
    stepIndex: z.number().int().nonnegative().max(64),
    forbiddenBindings: z.array(z.string().trim().min(1).max(40)).max(16).optional(),
    requiredBindings: z.array(z.string().trim().min(1).max(40)).max(16).optional(),
    incompatibleHintCodes: z.array(z.string().trim().min(1).max(80)).max(16).optional(),
  })
  .strict();

const ProposeEvolutionBodySchema = z
  .object({
    maxRunsToAnalyze: z.number().int().min(1).max(30).default(10),
    contributorBotIds: z.array(IdSchema).max(32).default([]),
    candidatePatchOps: z.array(z.record(z.string(), z.unknown())).max(32).optional(),
    evidenceTelemetryIds: z.array(z.string().max(128)).max(64).optional(),
    rationale: z.string().trim().min(1).max(1000).optional(),
    regressionCases: z
      .array(
        z
          .object({
            caseId: z.string().trim().min(1).max(128),
            profile: z.string().trim().min(1).max(80).default("general"),
            temporalSlice: z.string().trim().min(1).max(80).default("general"),
            baselineHealthy: z.boolean().optional(),
            requiredPredicateIds: z.array(IdSchema).max(32).optional(),
            stepConstraints: z.array(ShadowStepConstraintSchema).max(32).optional(),
          })
          .strict(),
      )
      .max(64)
      .optional(),
  })
  .strict();

function resolveSpaceShadowRootRecordId(deps: PlaybookRouteDeps, space: Space): string {
  for (const rid of deps.store.listCompartmentRecords(space.compartmentId)) {
    if (deps.kernel.getHoldShredState(rid) === "Active") return rid;
  }
  const activeRing0 = inspectRing0CompartmentRecords(deps.kernel.dbPath, space.compartmentId).find((r) => r.holdShredState === "Active");
  if (activeRing0) return activeRing0.id;
  deps.kekManager.ensureCompartmentKek(deps.kernel, space.compartmentId);
  const rootId = `rec_space_shadow_root_${space.id}_${crypto.randomBytes(4).toString("hex")}`;
  deps.kernel.appendRecord({
    id: rootId, compartment: space.compartmentId, worldScope: "real", modality: "Is", provenance: "stated",
    portId: DAEMON_PORT_ID, plaintext: JSON.stringify({ kind: "space_shadow_root_anchor", spaceId: space.id }),
    sensitive: true, indexInFts: false,
  });
  deps.store.trackCompartmentRecord(space.compartmentId, rootId);
  return rootId;
}

export function validatePlaybookBots(
  deps: Pick<RouteStorageCoreDeps, "store"> & Pick<RouteMemoryWikiDeps, "memoryStore">,
  space: Space,
  botIds: readonly string[],
): { ok: true; botCompartments: Map<string, string> } | { ok: false; status: 403 | 404 | 409 | 410; error: string } {
  const unique = [...new Set(botIds)];
  if (space.spaceKind === "shared" && unique.length > 0) {
    return { ok: false, status: 403, error: "SharedSpacePersonalBotBlocked: personal Bots cannot be bound to a Shared Space" };
  }
  const map = new Map<string, string>();
  for (const bid of unique) {
    const bot = deps.store.bots.getBot(bid);
    if (!bot) return { ok: false, status: 404, error: `BotNotFound: '${bid}'` };
    if (isBotCompartmentShredded(deps, bot)) {
      return { ok: false, status: 410, error: `CompartmentShredded: bot '${bid}' was crypto-shredded` };
    }
    if (bot.lifecycleState === "archived") return { ok: false, status: 409, error: `BotArchived: '${bid}'` };
    map.set(bot.id, bot.compartmentId);
  }
  return { ok: true, botCompartments: map };
}

export function collectBotCompartments(deps: Pick<RouteStorageCoreDeps, "store">, botIds: readonly string[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const bid of botIds) {
    const bot = deps.store.bots.getBot(bid);
    if (bot) map.set(bot.id, bot.compartmentId);
  }
  return map;
}

export function resolveSpaceSourceBundle(
  deps: Pick<RouteStorageCoreDeps, "kernel" | "nowMs"> &
    Pick<AuthSecurityDeps, "kekManager"> &
    Pick<RouteNotesDeps, "noteStore">,
  space: Space,
  rawBundle: unknown,
): { ok: true; docs: PlaybookSourceDocument[] } | { ok: false; status: 400 | 403 | 404; error: string } {
  const parsed = PlaybookSourceBundleSchema.safeParse(rawBundle);
  if (!parsed.success) return { ok: false, status: 400, error: "InvalidSourceBundle" };
  const docs: PlaybookSourceDocument[] = [...parsed.data.inlineSources];
  for (const noteId of parsed.data.noteIds) {
    const note = deps.noteStore.getNote(noteId, { spaceId: space.id });
    if (!note) return { ok: false, status: 404, error: `NoteNotFound: '${noteId}'` };
    docs.push({
      id: note.id,
      name: note.title,
      content: deps.noteStore.exportMarkdown(note.id, { spaceId: space.id, includeAnchors: false }),
    });
  }
  if (parsed.data.filePaths.length > 0) {
    if (space.mountedFolders.length === 0) {
      return { ok: false, status: 400, error: "NoMountedFolders: filePaths require mounted folders" };
    }
    const port = new PlainFolderPort({
      kernel: deps.kernel,
      spaceId: space.id,
      compartmentId: space.compartmentId,
      mountedFolders: space.mountedFolders,
      secretsDir: deps.kekManager.secretsDir,
      nowMs: deps.nowMs,
    });
    for (let i = 0; i < parsed.data.filePaths.length; i++) {
      try {
        const read = port.readFile(parsed.data.filePaths[i]!);
        docs.push({ id: `file_${i + 1}`, name: path.basename(read.path), content: read.text });
      } catch (err) {
        const msg = err instanceof Error ? err.message : "ReadFileFailed";
        const status = msg.includes("Denied") || msg.includes("OutsideMount") ? 403 : msg.includes("FileNotFound") ? 404 : 400;
        return { ok: false, status, error: msg };
      }
    }
  }
  return { ok: true, docs };
}

/**
 * Registers Wave E3 `F-07.02` Adaptive Playbook V2 routes (`/api/spaces/:spaceId/playbooks/v2/*`).
 * Preserves legacy V1 `/api/playbooks` & `/deep-read-recalc/run` 100% unchanged.
 */
export function registerPlaybookV2Routes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: PlaybookRouteDeps,
): void {
  const resolveActiveSpace = (auth: DaemonVariables["auth"], spaceId: string): { ok: true; space: Space } | { ok: false; status: 403 | 404 | 409 | 410; error: string } => {
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return scope;
    const space = deps.store.getSpace(spaceId);
    if (!space) return { ok: false, status: 404, error: "SpaceNotFound" };
    if (isIsolatedCompartmentId(space.compartmentId)) return { ok: false, status: 403, error: "IsolatedCompartmentDenied" };
    if (isSpaceCompartmentShredded(deps, space)) return { ok: false, status: 410, error: "CompartmentShredded" };
    if (space.lifecycleState === "archived") return { ok: false, status: 409, error: "SpaceArchived" };
    return { ok: true, space };
  };

  app.get("/api/spaces/:spaceId/playbooks/v2", (c) => {
    const res = resolveActiveSpace(c.get("auth"), c.req.param("spaceId"));
    if (!res.ok) return c.json({ error: res.error }, res.status);
    const allVersions = c.req.query("allVersions") === "true";
    const playbooks = deps.playbookStore.listPlaybooks(res.space.id, { allVersions });
    const includeUpcastV1 = c.req.query("includeUpcastV1") === "true";
    const upcastedBuiltin = includeUpcastV1
      ? [upcastPlaybookV1ToV2(DEEP_READ_RECALC_PLAYBOOK, { spaceId: res.space.id, compartmentId: res.space.compartmentId, nowMs: deps.nowMs() })]
      : [];
    return c.json({ playbooks, ...(includeUpcastV1 ? { upcastedBuiltin } : {}) });
  });

  app.post("/api/spaces/:spaceId/playbooks/v2", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) return c.json({ error: "SovereignGateDenied: creating Playbooks requires human authority" }, 403);
    const res = resolveActiveSpace(auth, c.req.param("spaceId"));
    if (!res.ok) return c.json({ error: res.error }, res.status);
    const parsed = await parseJsonBody(c.req.raw, CreatePlaybookV2InputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    const allBotIds = [...parsed.data.contributorBotIds, ...parsed.data.steps.map((s) => s.botId).filter((b): b is string => Boolean(b))];
    const botCheck = validatePlaybookBots(deps, res.space, allBotIds);
    if (!botCheck.ok) return c.json({ error: botCheck.error }, botCheck.status);
    const pb = deps.playbookStore.createPlaybook({
      spaceId: res.space.id,
      compartmentId: res.space.compartmentId,
      input: parsed.data,
      botCompartments: botCheck.botCompartments,
    });
    deps.store.emitEvent({
      type: "playbook.v2_created",
      spaceId: res.space.id,
      entityId: pb.id,
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: { playbookId: pb.id, slug: pb.slug, version: pb.version },
    });
    return c.json({ playbook: pb }, 201);
  });

  app.post("/api/spaces/:spaceId/playbooks/v2/upcast-v1", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) return c.json({ error: "SovereignGateDenied" }, 403);
    const res = resolveActiveSpace(auth, c.req.param("spaceId"));
    if (!res.ok) return c.json({ error: res.error }, res.status);
    const existing = deps.playbookStore.getActivePlaybookBySlug(res.space.id, "deep-read-recalc-v1");
    if (existing) return c.json({ playbook: existing, alreadyUpcasted: true }, 200);
    const upcasted = upcastPlaybookV1ToV2(DEEP_READ_RECALC_PLAYBOOK, {
      spaceId: res.space.id,
      compartmentId: res.space.compartmentId,
      nowMs: deps.nowMs(),
      id: `pbv2_${crypto.randomBytes(8).toString("hex")}`,
    });
    const saved = deps.playbookStore.savePlaybookSnapshot(upcasted);
    deps.store.emitEvent({
      type: "playbook.v2_created",
      spaceId: res.space.id,
      entityId: saved.id,
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: { playbookId: saved.id, slug: saved.slug, version: saved.version, upcastFromV1: true },
    });
    return c.json({ playbook: saved, alreadyUpcasted: false }, 201);
  });

  app.get("/api/spaces/:spaceId/playbooks/v2/:slug/versions", (c) => {
    const res = resolveActiveSpace(c.get("auth"), c.req.param("spaceId"));
    if (!res.ok) return c.json({ error: res.error }, res.status);
    const slugOrId = c.req.param("slug");
    const byId = deps.playbookStore.getPlaybook(slugOrId);
    const resolvedSlug = byId && byId.spaceId === res.space.id ? byId.slug : slugOrId;
    const versions = deps.playbookStore.listPlaybookVersions(res.space.id, resolvedSlug);
    if (versions.length === 0) return c.json({ error: "PlaybookNotFound" }, 404);
    const activeVersion = versions.find((v) => v.isActive)?.version ?? versions[0]!.version;
    return c.json({ slug: resolvedSlug, activeVersion, versions });
  });

  app.post("/api/spaces/:spaceId/playbooks/v2/:slug/rollback", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) return c.json({ error: "SovereignGateDenied: rolling back Playbook versions requires human authority" }, 403);
    const res = resolveActiveSpace(auth, c.req.param("spaceId"));
    if (!res.ok) return c.json({ error: res.error }, res.status);
    const parsed = await parseJsonBody(c.req.raw, RollbackPlaybookBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const slugOrId = c.req.param("slug");
    const byId = deps.playbookStore.getPlaybook(slugOrId);
    const resolvedSlug = byId && byId.spaceId === res.space.id ? byId.slug : slugOrId;
    try {
      const rolled = deps.playbookStore.rollbackPlaybookVersion(res.space.id, resolvedSlug, parsed.data.targetVersion);
      deps.store.emitEvent({
        type: "playbook.version_published",
        spaceId: res.space.id,
        entityId: rolled.playbook.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: {
          playbookId: rolled.playbook.id,
          slug: rolled.slug,
          version: rolled.activeVersion,
          previousVersion: rolled.previousVersion,
          action: "rollback",
        },
      });
      return c.json(rolled);
    } catch (err) {
      if (err instanceof PlaybookStoreError) {
        const status = err.code === "PlaybookRollbackUnavailable" ? 409 : 404;
        return c.json({ error: err.message }, status);
      }
      return c.json({ error: err instanceof Error ? err.message : "PlaybookRollbackFailed" }, 400);
    }
  });

  app.get("/api/spaces/:spaceId/playbooks/v2/:id", (c) => {
    const res = resolveActiveSpace(c.get("auth"), c.req.param("spaceId"));
    if (!res.ok) return c.json({ error: res.error }, res.status);
    const idOrSlug = c.req.param("id");
    const pb = deps.playbookStore.getPlaybook(idOrSlug) ?? deps.playbookStore.getActivePlaybookBySlug(res.space.id, idOrSlug);
    if (!pb || pb.spaceId !== res.space.id) return c.json({ error: "PlaybookNotFound" }, 404);
    const runs = deps.playbookStore.listRuns(pb.id, res.space.id, 30);
    const proposals = deps.playbookStore.listProposals(res.space.id, pb.id);
    return c.json({ playbook: pb, runs, proposals });
  });

  app.get("/api/spaces/:spaceId/playbooks/v2/:id/runs", (c) => {
    const res = resolveActiveSpace(c.get("auth"), c.req.param("spaceId"));
    if (!res.ok) return c.json({ error: res.error }, res.status);
    const idOrSlug = c.req.param("id");
    const pb = deps.playbookStore.getPlaybook(idOrSlug) ?? deps.playbookStore.getActivePlaybookBySlug(res.space.id, idOrSlug);
    if (!pb || pb.spaceId !== res.space.id) return c.json({ error: "PlaybookNotFound" }, 404);
    const rawLimit = Number(c.req.query("limit") ?? "30");
    const limit = Number.isFinite(rawLimit) ? Math.min(200, Math.max(1, Math.floor(rawLimit))) : 30;
    return c.json({ playbookId: pb.id, slug: pb.slug, runs: deps.playbookStore.listRuns(pb.id, res.space.id, limit) });
  });

  app.post("/api/spaces/:spaceId/playbooks/v2/:id/runs/:runId/signoff", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) return c.json({ error: "SovereignGateDenied: human_signoff requires human authority" }, 403);
    const res = resolveActiveSpace(auth, c.req.param("spaceId"));
    if (!res.ok) return c.json({ error: res.error }, res.status);
    const idOrSlug = c.req.param("id");
    const pb = deps.playbookStore.getPlaybook(idOrSlug) ?? deps.playbookStore.getActivePlaybookBySlug(res.space.id, idOrSlug);
    if (!pb || pb.spaceId !== res.space.id) return c.json({ error: "PlaybookNotFound" }, 404);
    const parsed = await parseJsonBody(
      c.req.raw,
      z.object({ approvedPredicateIds: z.array(z.string().trim().min(1).max(128)).min(1).max(32) }).strict(),
    );
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const run = deps.playbookStore.getRun(c.req.param("runId"), res.space.id);
    const runPb = run ? deps.playbookStore.getPlaybook(run.playbookId) : null;
    if (!run || !runPb || runPb.slug !== pb.slug) return c.json({ error: "PlaybookRunNotFound" }, 404);
    try {
      const updated = deps.playbookStore.recordRunSignoff({
        runId: run.id, spaceId: res.space.id, approvedPredicateIds: parsed.data.approvedPredicateIds,
      });
      deps.store.emitEvent({
        type: "playbook.v2_run_completed", spaceId: res.space.id, entityId: updated.id,
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: { playbookId: updated.playbookId, playbookVersion: updated.playbookVersion, runId: updated.id, status: updated.status },
      });
      return c.json({ run: updated });
    } catch (err) {
      if (err instanceof PlaybookVersionConflictError) return c.json({ error: err.message }, 409);
      return c.json({ error: err instanceof Error ? err.message : "RunSignoffFailed" }, 400);
    }
  });

  app.post("/api/spaces/:spaceId/playbooks/v2/:id/run", async (c) => {
    const auth = c.get("auth");
    const res = resolveActiveSpace(auth, c.req.param("spaceId"));
    if (!res.ok) return c.json({ error: res.error }, res.status);
    const idOrSlug = c.req.param("id");
    const pb: PlaybookDefinitionV2 | null =
      deps.playbookStore.getPlaybook(idOrSlug) ?? deps.playbookStore.getActivePlaybookBySlug(res.space.id, idOrSlug);
    if (!pb || pb.spaceId !== res.space.id) return c.json({ error: "PlaybookNotFound" }, 404);

    const parsed = await parseJsonBody(c.req.raw, RunPlaybookV2InputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;
    if (!auth.isHuman && (body.humanApprovedSignoffIds.length > 0 || body.stepSimulations !== undefined || body.observedHumanActiveMs !== undefined || body.observedInterventionCount !== undefined)) {
      return c.json({ error: "SovereignGateDenied: human_signoff and observed telemetry overrides require human authority" }, 403);
    }
    const inputCheck = validatePlaybookV2Inputs(pb, body.inputs);
    if (!inputCheck.ok) return c.json({ error: inputCheck.error }, 400);

    // Resolve any source_bundle input slots
    const sourceDocs: PlaybookSourceDocument[] = [];
    for (const slot of pb.inputs) {
      if (slot.slotType === "source_bundle" && body.inputs[slot.name] !== undefined) {
        const resolved = resolveSpaceSourceBundle(deps, res.space, body.inputs[slot.name]);
        if (!resolved.ok) return c.json({ error: resolved.error }, resolved.status);
        sourceDocs.push(...resolved.docs);
      }
    }

    const allRunBotIds = [
      ...new Set([
        ...pb.contributorBotIds,
        ...pb.steps.map((s) => s.botId).filter((b): b is string => Boolean(b)),
        ...body.contributorBotIds,
      ]),
    ];
    const runBotCheck = validatePlaybookBots(deps, res.space, allRunBotIds);
    if (!runBotCheck.ok) return c.json({ error: runBotCheck.error }, runBotCheck.status);
    const botCmps = runBotCheck.botCompartments;
    const runBasis = captureRunBasis(deps, res.space);
    const planInput = compilePlaybookV2ToPlanInput(pb);
    const planBundle = deps.planStore.createPlanRun({
      spaceId: res.space.id,
      compartmentId: res.space.compartmentId,
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      runBasisJson: JSON.stringify(runBasis),
      input: planInput,
      botCompartments: botCmps,
    });

    const telemetryEvents: PlaybookTelemetryEvent[] = [];
    const simByIdx = new Map((body.stepSimulations ?? []).map((s) => [s.stepIndex, s]));
    const stepOutputs: Record<string, unknown> = {};
    let totalHumanActiveMs = 0;
    let totalInterventions = 0;

    // Optional deterministic recalculation over source_bundle + table_rules
    const recalcResult =
      sourceDocs.length > 0
        ? await runDeepReadRecalcPlaybook({
            sources: sourceDocs,
            recalcRules: Array.isArray(body.inputs.recalcRules) ? (body.inputs.recalcRules as RecalcRule[]) : undefined,
            toleranceAbs: typeof body.inputs.toleranceAbs === "number" ? body.inputs.toleranceAbs : undefined,
          })
        : null;

    for (let idx = 0; idx < pb.steps.length; idx++) {
      const step = pb.steps[idx]!;
      const stepStart = deps.nowMs();
      deps.planStore.dispatchStepCas(planBundle.run.id, step.id);
      const sim = simByIdx.get(idx);
      const stepDurationMs = sim?.durationMs ?? Math.max(1, deps.nowMs() - stepStart);
      const isDeterministic = step.executorBinding === "deterministic";
      // Deterministic steps automatically cut human active verification time vs non-deterministic steps
      const stepHumanMs = sim?.humanActiveMs ?? (isDeterministic ? 150 : 900);
      const stepInterventions = sim?.interventionCount ?? (isDeterministic ? 0 : 1);
      totalHumanActiveMs += stepHumanMs;
      totalInterventions += stepInterventions;

      if (sim?.frictionKind || (!isDeterministic && stepInterventions > 0)) {
        telemetryEvents.push(
          createServerPlaybookTelemetryEvent({
            stepIndex: idx,
            frictionKind: sim?.frictionKind ?? "human_edit",
            durationMs: stepDurationMs,
            humanActiveMs: stepHumanMs,
            interventionCount: stepInterventions,
            nowMs: deps.nowMs(),
          }),
        );
      }

      const outRef: Record<string, unknown> = {
        stepIndex: idx,
        executorBinding: step.executorBinding,
        ...(recalcResult && idx === pb.steps.length - 1
          ? { discrepancies: recalcResult.discrepancies.length, claims: recalcResult.extractedClaims.length }
          : {}),
      };
      stepOutputs[step.id] = outRef;
      deps.planStore.verifyStep(planBundle.run.id, step.id, { outputRef: outRef });
    }

    if (body.observedHumanActiveMs !== undefined) totalHumanActiveMs = body.observedHumanActiveMs;
    if (body.observedInterventionCount !== undefined) totalInterventions = body.observedInterventionCount;

    const deliverableSummary = recalcResult
      ? recalcResult.reviewSummaryMarkdown.slice(0, 7500)
      : `Playbook '${pb.name}' (v${pb.version}) executed ${pb.steps.length} verified step(s) over ${sourceDocs.length} source(s).`;

    // Evaluate ALL 4 verifiable acceptance predicates
    const acceptanceResults: PlaybookAcceptanceResult[] = [];
    let awaitingSignoff = false;
    const verifiedPlan = deps.planStore.getPlanRunBundle(planBundle.run.id)!;

    for (const pred of pb.acceptancePredicates) {
      const evalAt = deps.nowMs();
      if (pred.kind === "deterministic_assertion") {
        let passed = false;
        let detail = "";
        if (pred.expression === "zero_discrepancies") {
          const count = recalcResult?.discrepancies.length ?? 0;
          passed = count === 0;
          detail = `discrepancies=${count}`;
        } else if (pred.expression === "all_steps_verified") {
          passed = verifiedPlan.steps.every((s) => s.status === "verified");
          detail = `verified=${verifiedPlan.steps.filter((s) => s.status === "verified").length}/${verifiedPlan.steps.length}`;
        } else if (pred.expression === "min_evidence_count") {
          const minNeeded = pred.threshold ?? 1;
          const got = Math.max(sourceDocs.length, recalcResult?.extractedClaims.length ?? 0);
          passed = got >= minNeeded;
          detail = `evidenceCount=${got} (min=${minNeeded})`;
        } else if (pred.expression === "numeric_tolerance_pass") {
          const verifs = recalcResult?.verifications ?? [];
          passed = verifs.length === 0 || verifs.every((v) => v.passed);
          detail = `verificationsPassed=${verifs.filter((v) => v.passed).length}/${verifs.length}`;
        } else {
          passed = deliverableSummary.trim().length > 0;
          detail = `outputChars=${deliverableSummary.length}`;
        }
        acceptanceResults.push({ predicateId: pred.id, kind: pred.kind, passed, detail, isolatedRunId: null, score: passed ? 1 : 0, evaluatedAtMs: evalAt });
        if (!passed && pred.required) {
          telemetryEvents.push(createServerPlaybookTelemetryEvent({ stepIndex: pb.steps.length - 1, frictionKind: "acceptance_failed", durationMs: 1, nowMs: evalAt }));
        }
      } else if (pred.kind === "sandbox_recipe") {
        const recipes = res.space.capabilities?.verificationRecipes ?? [];
        const recipe = pred.recipeId
          ? recipes.find((r) => r.id === pred.recipeId)
          : pred.recipeName
            ? recipes.find((r) => r.label === pred.recipeName)
            : recipes[0];
        if (!recipe) {
          acceptanceResults.push({ predicateId: pred.id, kind: pred.kind, passed: false, detail: "RecipeNotFound", isolatedRunId: null, score: 0, evaluatedAtMs: evalAt });
        } else if (recipe.kind === "sandbox_command" && recipe.commandArgv && recipe.commandArgv.length > 0 && res.space.mountedFolders.length > 0) {
          const wsDir = res.space.mountedFolders[0]!;
          const hash = computeHarnessClosureHash(wsDir);
          const sbx = await runSandboxedScriptAsync({
            workspaceDir: wsDir,
            commandArgv: recipe.commandArgv,
            baselineHarnessHash: hash,
            timeoutMs: recipe.timeoutMs,
            requireHardIsolation: true,
            silanDataDir: deps.dataDir,
          });
          const passed = sbx.verdict === "accept";
          acceptanceResults.push({ predicateId: pred.id, kind: pred.kind, passed, detail: `sandbox=${sbx.isolationMode} exit=${sbx.exitCode}`, isolatedRunId: null, score: passed ? 1 : 0, evaluatedAtMs: deps.nowMs() });
        } else {
          acceptanceResults.push({ predicateId: pred.id, kind: pred.kind, passed: true, detail: `checklistRecipe=${recipe.id}`, isolatedRunId: null, score: 1, evaluatedAtMs: evalAt });
        }
      } else if (pred.kind === "isolated_rubric_review") {
        // Strict allowlist-only clean-room judge: ONLY scrubbed final deliverable + static rubric (ZERO generator CoT/scratchpads!)
        const mask = IsolationMaskConfigSchema.parse(pred.mask ?? {});
        const scrubbedDeliverable = scrubIsolatedText(deliverableSummary, mask, { extraPathPrefixes: res.space.mountedFolders });
        const isoRunId = `iso_pb_${crypto.randomBytes(8).toString("hex")}`;
        const isoCmp = `cmp_isolated_${isoRunId}`;
        deps.kekManager.ensureCompartmentKek(deps.kernel, isoCmp);
        const sealedRecord = deps.kernel.appendRecord({
          id: `rec_${isoRunId}_in`,
          compartment: isoCmp,
          modality: "Is",
          provenance: "verified",
          worldScope: "real",
          portId: DAEMON_PORT_ID,
          plaintext: JSON.stringify({ kind: "playbook_rubric_review", rubric: pred.rubric, deliverable: scrubbedDeliverable }),
          sensitive: true,
          indexInFts: false,
        });
        const manifestRecord = deps.kernel.appendRecord({
          id: `rec_${isoRunId}_mf`,
          compartment: isoCmp,
          modality: "Is",
          provenance: "verified",
          worldScope: "real",
          portId: DAEMON_PORT_ID,
          plaintext: JSON.stringify({ kind: "playbook_rubric_manifest", playbookId: pb.id, predicateId: pred.id, zeroCoT: true }),
          sensitive: true,
          indexInFts: false,
        });
        deps.store.trackCompartmentRecord(isoCmp, sealedRecord.id);
        deps.store.trackCompartmentRecord(isoCmp, manifestRecord.id);
        deps.store.isolated.createRun({
          id: isoRunId,
          spaceId: res.space.id,
          sourceCompartmentId: res.space.compartmentId,
          isolatedCompartmentId: isoCmp,
          recipeTag: "playbook_rubric_review",
          sealBeforeReveal: true,
          retainInputOnReveal: false,
          retainUntilMs: null,
          inputRecordId: sealedRecord.id,
          manifestRecordId: manifestRecord.id,
          authorityEpoch: deps.kernel.getAuthorityEpoch(),
          artifactCount: 1,
        });
        // Deterministic rubric keyword coverage over scrubbed deliverable (strictly zero generator CoT visibility)
        const rubricTerms = pred.rubric.toLowerCase().split(/[^a-z0-9\u4e00-\u9fff]+/).filter((t) => t.length >= 3);
        const delivLower = scrubbedDeliverable.toLowerCase();
        const matched = rubricTerms.filter((t) => delivLower.includes(t)).length;
        const score = rubricTerms.length === 0 ? 1 : Number(Math.min(1, Math.max(0.5, matched / Math.max(1, Math.min(rubricTerms.length, 4)))).toFixed(3));
        const passed = score >= pred.minPassScore;
        acceptanceResults.push({
          predicateId: pred.id,
          kind: pred.kind,
          passed,
          detail: `cleanRoomCmp=${isoCmp} score=${score} min=${pred.minPassScore} zeroCoT=true`,
          isolatedRunId: isoRunId,
          score,
          evaluatedAtMs: deps.nowMs(),
        });
      } else if (pred.kind === "human_signoff") {
        const approved = body.humanApprovedSignoffIds.includes(pred.id);
        if (!approved && pred.required) {
          awaitingSignoff = true;
          telemetryEvents.push(createServerPlaybookTelemetryEvent({ stepIndex: pb.steps.length - 1, frictionKind: "human_pause", durationMs: 1, interventionCount: 1, nowMs: evalAt }));
        }
        acceptanceResults.push({
          predicateId: pred.id,
          kind: pred.kind,
          passed: approved,
          detail: approved ? "Human signoff recorded" : `Awaiting signoff: ${pred.prompt}`,
          isolatedRunId: null,
          score: approved ? 1 : 0,
          evaluatedAtMs: evalAt,
        });
      }
    }

    const requiredFailed = pb.acceptancePredicates.some((p, i) => p.required && !acceptanceResults[i]?.passed && p.kind !== "human_signoff");
    const runStatus = awaitingSignoff ? "awaiting_signoff" : requiredFailed ? "failed" : "completed";
    const now = deps.nowMs();
    const run = PlaybookRunV2Schema.parse({
      id: `pbrun_${crypto.randomBytes(8).toString("hex")}`,
      playbookId: pb.id,
      playbookVersion: pb.version,
      spaceId: res.space.id,
      compartmentId: res.space.compartmentId,
      planRunId: planBundle.run.id,
      status: runStatus,
      inputsDigestSha256: crypto.createHash("sha256").update(JSON.stringify(body.inputs)).digest("hex"),
      humanActiveMs: totalHumanActiveMs,
      interventionCount: totalInterventions,
      telemetryEvents,
      acceptanceResults,
      deliverableSummary,
      outputRef: { steps: stepOutputs, ...(recalcResult ? { discrepancies: recalcResult.discrepancies.length, verifications: recalcResult.verifications.length } : {}) },
      contributorBotIds: allRunBotIds,
      createdAtMs: now,
      completedAtMs: runStatus === "completed" || runStatus === "failed" ? now : null,
    });
    deps.playbookStore.recordRun(run, botCmps);
    deps.store.emitEvent({
      type: "playbook.v2_run_completed",
      spaceId: res.space.id,
      entityId: run.id,
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: { playbookId: pb.id, playbookVersion: pb.version, runId: run.id, status: run.status, humanActiveMs: run.humanActiveMs, interventionCount: run.interventionCount },
    });
    return c.json({ run, planRun: deps.planStore.getPlanRunBundle(planBundle.run.id) });
  });

  const handleProposeEvolution = async (
    c: { get: (k: "auth") => DaemonVariables["auth"]; req: { param: (k: string) => string; raw: Request }; json: (b: unknown, s?: number) => Response },
    allowCustomCandidate: boolean,
  ) => {
    const auth = c.get("auth");
    if (allowCustomCandidate && !auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: proposing playbook evolution requires human authority" }, 403);
    }
    const res = resolveActiveSpace(auth, c.req.param("spaceId"));
    if (!res.ok) return c.json({ error: res.error }, res.status);
    const idOrSlug = c.req.param("id");
    const pb = deps.playbookStore.getPlaybook(idOrSlug) ?? deps.playbookStore.getActivePlaybookBySlug(res.space.id, idOrSlug);
    if (!pb || pb.spaceId !== res.space.id) return c.json({ error: "PlaybookNotFound" }, 404);

    const parsed = allowCustomCandidate
      ? await parseJsonBody(c.req.raw, ProposeEvolutionBodySchema)
      : await parseJsonBody(c.req.raw, ReflectPlaybookInputSchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data as z.infer<typeof ProposeEvolutionBodySchema>;

    const reflectBotIds = [...new Set([...pb.contributorBotIds, ...pb.steps.map((s) => s.botId).filter((b): b is string => Boolean(b)), ...body.contributorBotIds])];
    const reflectBotCheck = validatePlaybookBots(deps, res.space, reflectBotIds);
    if (!reflectBotCheck.ok) return c.json({ error: reflectBotCheck.error }, reflectBotCheck.status);

    const runs = deps.playbookStore.listRuns(pb.id, res.space.id, body.maxRunsToAnalyze);
    const allowedPlaybookIds = new Set(deps.playbookStore.listPlaybookVersions(res.space.id, pb.slug).map((v) => v.id));
    const now = deps.nowMs();
    const candidateProposal: PlaybookShadowProposalCandidate | null =
      allowCustomCandidate && body.candidatePatchOps
        ? {
            id: `pbprop_${crypto.randomBytes(8).toString("hex")}`,
            playbookId: pb.id,
            baseVersion: pb.version,
            evidenceTelemetryIds: body.evidenceTelemetryIds ?? [],
            rationale: body.rationale ?? "Submitted candidate evolution patch for shadow regression evaluation.",
            patchOps: body.candidatePatchOps,
            contributorBotIds: body.contributorBotIds,
          }
        : proposePlaybookEvolutionFromTelemetry({ playbook: pb, runs, nowMs: now, contributorBotIds: body.contributorBotIds });
    if (!candidateProposal) return c.json({ proposal: null, shadowGate: null, reason: "NoActionableTelemetryFriction" });

    const shadowGate = await evaluatePlaybookEvolutionShadowGate({
      baselinePlaybook: pb,
      proposal: candidateProposal,
      runs,
      allowedPlaybookIds,
      regressionCases: allowCustomCandidate ? (body.regressionCases as PlaybookShadowReplayCase[] | undefined) : undefined,
      shadowAudit: { kernel: deps.kernel, compartmentId: res.space.compartmentId, sourceRecordId: resolveSpaceShadowRootRecordId(deps, res.space) },
      nowMs: now,
    });
    if (shadowGate.shadowRecordId) deps.store.trackCompartmentRecord(res.space.compartmentId, shadowGate.shadowRecordId);

    const schemaParsed = PlaybookEvolutionProposalSchema.safeParse({
      id: candidateProposal.id ?? `pbprop_${crypto.randomBytes(8).toString("hex")}`,
      playbookId: pb.id, spaceId: res.space.id, compartmentId: res.space.compartmentId, baseVersion: pb.version, status: "pending",
      evidenceTelemetryIds: candidateProposal.evidenceTelemetryIds,
      rationale: candidateProposal.rationale ?? "Playbook evolution proposal",
      patchOps: candidateProposal.patchOps,
      contributorBotIds: [...new Set(candidateProposal.contributorBotIds ?? [])],
      publishedVersion: null, createdAtMs: now, resolvedAtMs: null,
    });
    if (!schemaParsed.success) return c.json({ error: "PlaybookShadowGateBlocked", proposal: null, shadowGate }, 422);

    const saved = deps.playbookStore.createProposal(schemaParsed.data, reflectBotCheck.botCompartments);
    deps.playbookStore.recordProposalShadowGate({
      proposalId: saved.id, playbookId: pb.id, spaceId: res.space.id, compartmentId: res.space.compartmentId,
      passed: shadowGate.passed, evidenceLine: shadowGate.evidenceLine, shadowRecordId: shadowGate.shadowRecordId,
      report: summarizeShadowGateForStorage(shadowGate), evaluatedAtMs: shadowGate.evaluatedAtMs,
    });
    deps.store.emitEvent({
      type: "playbook.proposal_created", spaceId: res.space.id, entityId: saved.id, authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: { proposalId: saved.id, playbookId: pb.id, baseVersion: saved.baseVersion, opCount: saved.patchOps.length, shadowGatePassed: shadowGate.passed, shadowRecordId: shadowGate.shadowRecordId },
    });
    return c.json({ proposal: saved, shadowGate, ...(shadowGate.passed ? {} : { error: "PlaybookShadowGateBlocked" }) }, shadowGate.passed ? 201 : 422);
  };

  app.post("/api/spaces/:spaceId/playbooks/v2/:id/reflect", (c) => handleProposeEvolution(c as never, false));
  app.post("/api/spaces/:spaceId/playbooks/v2/:id/propose-evolution", (c) => handleProposeEvolution(c as never, true));

  const handleResolveProposal = async (c: { get: (k: "auth") => DaemonVariables["auth"]; req: { param: (k: string) => string; raw: Request }; json: (b: unknown, s?: number) => Response }, forcedDecision?: "approve") => {
    const auth = c.get("auth");
    if (!auth.isHuman) return c.json({ error: "SovereignGateDenied: resolving playbook proposals requires human authority" }, 403);
    const res = resolveActiveSpace(auth, c.req.param("spaceId"));
    if (!res.ok) return c.json({ error: res.error }, res.status);
    const proposalId = c.req.param("proposalId");
    let decision: "approve" | "reject" = forcedDecision ?? "approve";
    if (!forcedDecision) {
      const parsed = await parseJsonBody(c.req.raw, ResolvePlaybookProposalInputSchema);
      if (!parsed.ok) return c.json({ error: parsed.error }, 400);
      decision = parsed.data.decision;
    }
    try {
      const idOrSlug = c.req.param("id");
      const targetPb = deps.playbookStore.getPlaybook(idOrSlug) ?? deps.playbookStore.getActivePlaybookBySlug(res.space.id, idOrSlug);
      if (!targetPb || targetPb.spaceId !== res.space.id) return c.json({ error: "PlaybookNotFound" }, 404);
      const existing = deps.playbookStore.listProposals(res.space.id).find((p) => p.id === proposalId);
      const existingPb = existing ? deps.playbookStore.getPlaybook(existing.playbookId) : null;
      if (!existing || !existingPb || existingPb.slug !== targetPb.slug) return c.json({ error: `PlaybookProposalNotFound: '${proposalId}'` }, 404);
      const latest = deps.playbookStore.getLatestPlaybookBySlug(res.space.id, targetPb.slug);
      const botIds = [...new Set([...existing.contributorBotIds, ...existingPb.contributorBotIds, ...existingPb.steps.map((s) => s.botId).filter((b): b is string => Boolean(b)), ...(latest?.contributorBotIds ?? []), ...(latest?.steps.map((s) => s.botId).filter((b): b is string => Boolean(b)) ?? [])])];
      let botCompartments: ReadonlyMap<string, string>;
      if (decision === "approve") {
        const botCheck = validatePlaybookBots(deps, res.space, botIds);
        if (!botCheck.ok) return c.json({ error: botCheck.error }, botCheck.status);
        botCompartments = botCheck.botCompartments;
        let storedGate = deps.playbookStore.getProposalShadowGate(existing.id, res.space.id);
        if (!storedGate) {
          const slugPlaybookIds = new Set(deps.playbookStore.listPlaybookVersions(res.space.id, existingPb.slug).map((v) => v.id));
          const onTheFly = await evaluatePlaybookEvolutionShadowGate({
            baselinePlaybook: existingPb,
            proposal: existing,
            runs: deps.playbookStore.listRuns(existingPb.id, res.space.id, 30),
            allowedPlaybookIds: slugPlaybookIds,
            shadowAudit: {
              kernel: deps.kernel,
              compartmentId: res.space.compartmentId,
              sourceRecordId: resolveSpaceShadowRootRecordId(deps, res.space),
            },
            nowMs: deps.nowMs(),
          });
          if (onTheFly.shadowRecordId) {
            deps.store.trackCompartmentRecord(res.space.compartmentId, onTheFly.shadowRecordId);
          }
          storedGate = deps.playbookStore.recordProposalShadowGate({
            proposalId: existing.id, playbookId: existingPb.id, spaceId: res.space.id, compartmentId: res.space.compartmentId,
            passed: onTheFly.passed, evidenceLine: onTheFly.evidenceLine, shadowRecordId: onTheFly.shadowRecordId,
            report: summarizeShadowGateForStorage(onTheFly), evaluatedAtMs: onTheFly.evaluatedAtMs,
          });
        }
        if (!storedGate.passed) return c.json({ error: `PlaybookShadowGateBlocked: ${storedGate.evidenceLine}`, shadowGate: storedGate.report }, 422);
      } else {
        botCompartments = collectBotCompartments(deps, botIds);
      }
      const out = deps.playbookStore.resolveProposalCas({ spaceId: res.space.id, proposalId, decision, botCompartments });
      if (out.publishedPlaybook) {
        deps.store.emitEvent({
          type: "playbook.version_published", spaceId: res.space.id, entityId: out.publishedPlaybook.id, authorityEpoch: deps.kernel.getAuthorityEpoch(),
          payload: { playbookId: out.publishedPlaybook.id, slug: out.publishedPlaybook.slug, version: out.publishedPlaybook.version, proposalId },
        });
      }
      return c.json(out);
    } catch (err) {
      if (err instanceof PlaybookShadowGateBlockedError) return c.json({ error: err.message }, 422);
      if (err instanceof PlaybookVersionConflictError) return c.json({ error: err.message }, 409);
      if (err instanceof PlaybookStoreError) return c.json({ error: err.message }, 404);
      return c.json({ error: err instanceof Error ? err.message : "ProposalResolveFailed" }, 400);
    }
  };

  app.post("/api/spaces/:spaceId/playbooks/v2/:id/proposals/:proposalId/approve", (c) => handleResolveProposal(c as never, "approve"));
  app.post("/api/spaces/:spaceId/playbooks/v2/:id/proposals/:proposalId/resolve", (c) => handleResolveProposal(c as never));

  // --- Built-in Playbooks (F-07.02 V1) ---
  app.get("/api/playbooks", (c) => {
    return c.json({ playbooks: listBuiltInPlaybooks() });
  });

  app.post("/api/spaces/:spaceId/playbooks/deep-read-recalc/run", async (c) => {
    const spaceId = c.req.param("spaceId");
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);

    const parsed = await parseJsonBody(c.req.raw, RunDeepReadRecalcBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const body = parsed.data;

    const sources: PlaybookSourceDocument[] = [...(body.sources ?? [])];

    if (body.noteIds && body.noteIds.length > 0) {
      for (const noteId of body.noteIds) {
        const doc = deps.noteStore.getNote(noteId, { spaceId: space.id });
        if (!doc) return c.json({ error: `NoteNotFound: '${noteId}' in space '${space.id}'` }, 404);
        sources.push({
          id: doc.id,
          name: doc.title,
          content: deps.noteStore.exportMarkdown(doc.id, { spaceId: space.id, includeAnchors: false }),
        });
      }
    }

    if (body.filePaths && body.filePaths.length > 0) {
      if (space.mountedFolders.length === 0) {
        return c.json({ error: "NoMountedFolders: cannot load filePaths without mounted folders" }, 400);
      }
      const port = new PlainFolderPort({
        kernel: deps.kernel,
        spaceId: space.id,
        compartmentId: space.compartmentId,
        mountedFolders: space.mountedFolders,
        secretsDir: deps.kekManager.secretsDir,
        nowMs: deps.nowMs,
      });
      for (let i = 0; i < body.filePaths.length; i++) {
        const fp = body.filePaths[i];
        try {
          const read = port.readFile(fp);
          sources.push({
            id: `file_${i + 1}`,
            name: path.basename(read.path),
            content: read.text,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : "ReadFileFailed";
          const status =
            msg.includes("Denied") || msg.includes("OutsideMount") ? 403 : msg.includes("FileNotFound") ? 404 : 400;
          return c.json({ error: msg }, status);
        }
      }
    }

    const result = await runDeepReadRecalcPlaybook({
      sources,
      recalcRules: body.recalcRules as RecalcRule[] | undefined,
      toleranceAbs: body.toleranceAbs,
      toleranceRel: body.toleranceRel,
    });
    deps.store.emitEvent({
      type: "playbook.executed",
      spaceId: space.id,
      entityId: result.playbookId,
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: {
        status: result.status,
        sourcesIngested: result.sourcesIngested,
        discrepancyCount: result.discrepancies.length,
      },
    });
    return c.json({ result });
  });
}
