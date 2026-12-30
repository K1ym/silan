import type { Hono } from "hono";
import { z } from "zod";
import {
  SeamsComponentConflictError,
  SeamsReplayGateBlockedError,
  SeamsStoreError,
  isValidSeamsTargetId,
} from "../../../../packages/cognition/src/index.ts";
import {
  IdSchema,
  SeamsAgingPolicySchema,
  SeamsFailureAttributionInputSchema,
  SeamsFailureTrajectoryEvidenceSchema,
  SeamsReplayTaskSpecSchema,
  type SeamsReplayTaskSpec,
  type Space,
} from "../../../../packages/contracts/src/index.ts";
import {
  UnrepresentableSpendCapError,
  UnverifiedModelPricingError,
} from "../../../../packages/ports/src/index.ts";
import { isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { listSharedSpaceCompartmentIds } from "../security/shared-space-policy.ts";
import {
  SeamsReplayProviderUnavailableError,
  runSeamsThreeTaskDraftReplay,
} from "../services/seams-paired-replay-runner.ts";
import {
  collectStringsFromUnknownPayload,
  draftAndSubmitSeamsProposal,
  hasDetectedSecretInSeamsTexts,
} from "../services/seams-proposer-service.ts";
import { buildCompartmentShredded410Body } from "../stores/cursor-monotonic.ts";
import type { DaemonVariables, RouteSafeDaemonDeps } from "../types.ts";
import { isIsolatedCompartmentId, isUnrestrictedHuman, parseJsonBody, readRawJsonBody, resolveAuthorizedSpaceId } from "./helpers.ts";
import { validatePlaybookBots } from "./playbooks.ts";

const ProbeScopeBodySchema = z
  .object({
    attribution: SeamsFailureAttributionInputSchema,
    stagnationUnfreezeThreshold: z.number().int().min(1).max(10).optional(),
  })
  .strict();

const SubmitProposalBodySchema = z
  .object({
    probeId: IdSchema.optional(),
    originTaskIds: z.array(IdSchema).min(1).max(32),
    patches: z.array(z.unknown()).min(1).max(16),
    supersedesTargetIds: z.array(z.unknown()).max(16).default([]),
    rationale: z.string().trim().min(1).max(1000),
    contributorBotIds: z.array(IdSchema).max(32).default([]),
    supportingMemoryIds: z.array(IdSchema).max(32).default([]),
    maxActiveCharsCeiling: z.number().int().min(64).max(64_000).optional(),
  })
  .strict();

const DraftProposalBodySchema = z
  .object({
    probeId: IdSchema,
    trajectory: SeamsFailureTrajectoryEvidenceSchema,
    provider: z.string().trim().min(1).max(64).optional(),
    modelId: z.string().trim().min(1).max(160).optional(),
    preferredProvider: z.string().trim().min(1).max(64).optional(),
    preferredModelId: z.string().trim().min(1).max(160).optional(),
    autoSubmit: z.boolean().default(true),
    timeoutMs: z.number().int().min(1_000).max(120_000).optional(),
    maxActiveCharsCeiling: z.number().int().min(64).max(64_000).optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.modelId !== undefined && val.provider === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["provider"],
        message: "provider is required when modelId is specified",
      });
    }
    if (val.preferredModelId !== undefined && val.preferredProvider === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["preferredProvider"],
        message: "preferredProvider is required when preferredModelId is specified",
      });
    }
    if (
      val.provider !== undefined &&
      val.preferredProvider !== undefined &&
      val.provider.trim().toLowerCase() !== val.preferredProvider.trim().toLowerCase()
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["preferredProvider"],
        message: "preferredProvider must match provider to prevent cross-provider trust-domain escape",
      });
    }
  });

const RunReplayBodySchema = z
  .object({
    tasks: z.array(SeamsReplayTaskSpecSchema).min(1).max(32),
    provider: z.string().trim().min(1).max(64).optional(),
    modelId: z.string().trim().min(1).max(160).optional(),
    maxCostUsd: z.number().finite().positive().max(50).nullable().optional(),
    cooldownMs: z.number().int().min(1000).max(7 * 86_400_000).optional(),
    armTimeoutMs: z.number().int().min(5_000).max(180_000).optional(),
  })
  .strict();

const VerifyModelSwitchBodySchema = z
  .object({
    provider: z.string().trim().min(1).max(64),
    modelId: z.string().trim().min(1).max(160),
    targetIds: z.array(z.string().trim().min(1).max(200)).max(16).optional(),
    tasks: z.array(SeamsReplayTaskSpecSchema).min(1).max(32),
    onIncompatible: z.enum(["isolate_model", "rollback"]).optional(),
    maxCostUsd: z.number().finite().positive().max(50).nullable().optional(),
    cooldownMs: z.number().int().min(1000).max(7 * 86_400_000).optional(),
    armTimeoutMs: z.number().int().min(5_000).max(180_000).optional(),
  })
  .strict();

const RollbackTargetBodySchema = z
  .object({
    targetId: z.string().trim().min(1).max(200),
    targetRevision: z.number().int().nonnegative().optional(),
    enterCooldownMs: z.number().int().min(1000).max(7 * 86_400_000).optional(),
    reason: z.string().trim().min(1).max(400).optional(),
    maxActiveCharsCeiling: z.number().int().min(64).max(64_000).optional(),
  })
  .strict();

const ReconcileCorrectionBodySchema = z
  .object({
    targetIds: z.array(z.string().trim().min(1).max(200)).min(1).max(16),
    restoreToBaseline: z.boolean().default(false),
    keepCurrentActive: z.boolean().default(false),
  })
  .strict();

const PromoteProposalBodySchema = z
  .object({
    maxActiveCharsCeiling: z.number().int().min(64).max(64_000).optional(),
  })
  .strict();

const PinRevisionBodySchema = z
  .object({
    pinned: z.boolean(),
    revision: z.number().int().min(1).optional(),
  })
  .strict();

const ReconcileAgingBodySchema = z
  .object({
    dryRun: z.boolean().default(false),
    policy: SeamsAgingPolicySchema.partial().optional(),
  })
  .strict();

const RestoreRetiredBodySchema = z
  .object({
    revision: z.number().int().min(1).optional(),
    resetOverrideCounters: z.boolean().default(true),
    maxActiveCharsCeiling: z.number().int().min(64).max(64_000).optional(),
  })
  .strict();

const ClearDegradedModelBodySchema = z
  .object({
    provider: z.string().trim().min(1).max(64),
    modelId: z.string().trim().min(1).max(160),
    revision: z.number().int().min(1).optional(),
  })
  .strict();

async function parseOptionalJsonBody<TSchema extends z.ZodTypeAny>(
  rawReq: Request,
  schema: TSchema,
): Promise<{ ok: true; data: z.infer<TSchema> } | { ok: false; error: string }> {
  let rawText = "";
  try {
    rawText = (await rawReq.text()).trim();
  } catch {
    return { ok: false, error: "InvalidJsonBody: failed to read request body" };
  }
  if (rawText.length === 0) {
    const emptyParsed = schema.safeParse({});
    return emptyParsed.success
      ? { ok: true, data: emptyParsed.data }
      : { ok: false, error: `InvalidJsonBody: ${emptyParsed.error.issues.map((i) => i.message).join("; ")}` };
  }
  let rawJson: unknown;
  try {
    rawJson = JSON.parse(rawText);
  } catch {
    return { ok: false, error: "InvalidJsonBody: malformed JSON" };
  }
  const parsed = schema.safeParse(rawJson);
  if (!parsed.success) {
    return {
      ok: false,
      error: `InvalidJsonBody: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
    };
  }
  return { ok: true, data: parsed.data };
}

function safeDecodeTargetIdParam(raw: string): string | null {
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    return null;
  }
}

const FORBIDDEN_CLIENT_SCOPE_FIELDS = ["probedEditableTargetIds", "maxTargets", "authorizedUnfrozenTargetIds"] as const;

function resolveActiveSeamsSpace(
  deps: RouteSafeDaemonDeps,
  auth: DaemonVariables["auth"],
  spaceId: string,
): { ok: true; space: Space } | { ok: false; status: 401 | 403 | 404 | 409 | 410; body: Record<string, unknown> } {
  if (!isUnrestrictedHuman(auth)) {
    return {
      ok: false,
      status: 403,
      body: { error: "SovereignGateDenied: modifying or inspecting SEAMS harness evolution requires unrestricted human authority" },
    };
  }
  const scope = resolveAuthorizedSpaceId(auth, spaceId);
  if (!scope.ok) return { ok: false, status: scope.status, body: { error: scope.error } };
  const space = deps.store.getSpace(spaceId);
  if (!space) return { ok: false, status: 404, body: { error: "SpaceNotFound" } };
  if (isIsolatedCompartmentId(space.compartmentId)) {
    return { ok: false, status: 403, body: { error: "IsolatedCompartmentDenied" } };
  }
  if (isSpaceCompartmentShredded(deps, space)) {
    return {
      ok: false,
      status: 410,
      body: buildCompartmentShredded410Body({
        compartmentId: space.compartmentId,
        shreddedSpaceId: space.id,
        snapshotCursor: deps.store.getLatestCursor(),
      }) as unknown as Record<string, unknown>,
    };
  }
  if (space.lifecycleState !== "active" || space.status === "dropped") {
    return { ok: false, status: 409, body: { error: `SpaceArchived: '${space.id}'` } };
  }
  return { ok: true, space };
}

function verifyPostAwaitSeamsLiveness(
  deps: RouteSafeDaemonDeps,
  auth: DaemonVariables["auth"],
  spaceId: string,
  expectedCompartmentId: string,
  contributorBotIds: readonly string[],
): { ok: true; space: Space } | { ok: false; status: 401 | 403 | 404 | 409 | 410; body: Record<string, unknown> } {
  const liveRes = resolveActiveSeamsSpace(deps, auth, spaceId);
  if (!liveRes.ok) return liveRes;
  if (liveRes.space.compartmentId !== expectedCompartmentId) {
    return { ok: false, status: 409, body: { error: "SpaceCompartmentChanged" } };
  }
  const botCheck = validatePlaybookBots(deps, liveRes.space, contributorBotIds);
  if (!botCheck.ok) {
    return { ok: false, status: botCheck.status, body: { error: botCheck.error } };
  }
  return { ok: true, space: liveRes.space };
}

function validateThreeTaskReplaySuite(
  tasks: readonly SeamsReplayTaskSpec[],
  originTaskIds?: readonly string[],
): { ok: true } | { ok: false; error: string } {
  const roles = new Set(tasks.map((t) => t.role));
  if (!roles.has("origin_failed") || !roles.has("adjacent_healthy") || !roles.has("holdout_transfer")) {
    return { ok: false, error: "IncompleteThreeTaskSuite" };
  }
  if (originTaskIds && originTaskIds.length > 0) {
    const originSet = new Set(originTaskIds);
    if (tasks.some((t) => t.role === "holdout_transfer" && originSet.has(t.taskId))) {
      return { ok: false, error: "HoldoutContaminatesOriginTask" };
    }
  }
  const ids = tasks.map((t) => t.taskId);
  if (new Set(ids).size !== ids.length) {
    return { ok: false, error: "DuplicateReplayTaskId" };
  }
  return { ok: true };
}

/**
 * Registers SEAMS + CLS-RSI atomic soft-harness evolution & 3-task draft-level paired replay routes
 * (`BOUNDARY-ROUTE-NO-SQL`: zero raw SQL or DB handle access; requires unrestricted human sovereign authority).
 */
export function registerSeamsRoutes(app: Hono<{ Variables: DaemonVariables }>, deps: RouteSafeDaemonDeps): void {
  const getSeamsStore = () => {
    if (!deps.seamsStore) throw new Error("SeamsStoreUnavailable");
    return deps.seamsStore;
  };

  app.get("/api/spaces/:spaceId/seams/state", (c) => {
    const res = resolveActiveSeamsSpace(deps, c.get("auth"), c.req.param("spaceId"));
    if (!res.ok) return c.json(res.body, res.status);
    const store = getSeamsStore();
    return c.json({
      spaceId: res.space.id,
      activeRevisions: store.listActiveRevisions(res.space.id),
      targetStates: store.listTargetStates(res.space.id),
      proposals: store.listProposals(res.space.id),
    });
  });

  app.post("/api/spaces/:spaceId/seams/probe", async (c) => {
    const auth = c.get("auth");
    const res = resolveActiveSeamsSpace(deps, auth, c.req.param("spaceId"));
    if (!res.ok) return c.json(res.body, res.status);
    const parsed = await parseJsonBody(c.req.raw, ProbeScopeBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const probeSecretTexts = [
      parsed.data.attribution.playbookSlug,
      parsed.data.attribution.clauseKey,
    ].filter((s): s is string => typeof s === "string" && s.length > 0);
    if (hasDetectedSecretInSeamsTexts(deps, auth, res.space, probeSecretTexts)) {
      return c.json(
        {
          error: "SecretDetectedInSeamsProbe",
          issues: [
            {
              index: -1,
              code: "secret_detected_in_probe",
              message: "Probe attribution contains Vault credentials or secret patterns and cannot be persisted.",
            },
          ],
        },
        422,
      );
    }
    const probe = getSeamsStore().probeScope({
      spaceId: res.space.id,
      compartmentId: res.space.compartmentId,
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      attribution: parsed.data.attribution,
      stagnationUnfreezeThreshold: parsed.data.stagnationUnfreezeThreshold,
    });
    return c.json({ probe });
  });

  app.post("/api/spaces/:spaceId/seams/draft-proposal", async (c) => {
    const auth = c.get("auth");
    const res = resolveActiveSeamsSpace(deps, auth, c.req.param("spaceId"));
    if (!res.ok) return c.json(res.body, res.status);

    const rawBody = await readRawJsonBody(c.req.raw);
    if (!rawBody.ok) return c.json({ error: rawBody.error }, 400);
    if (rawBody.raw && typeof rawBody.raw === "object" && !Array.isArray(rawBody.raw)) {
      const rec = rawBody.raw as Record<string, unknown>;
      for (const forbiddenKey of FORBIDDEN_CLIENT_SCOPE_FIELDS) {
        if (forbiddenKey in rec) {
          return c.json(
            {
              error: "SeamsTargetValidationBlocked",
              proposal: null,
              issues: [
                {
                  index: -1,
                  code: "client_scope_override_forbidden",
                  message: `Client-supplied '${forbiddenKey}' is forbidden; call POST /seams/probe and pass server-minted 'probeId'.`,
                },
              ],
            },
            422,
          );
        }
      }
    }

    const parsed = DraftProposalBodySchema.safeParse(rawBody.raw);
    if (!parsed.success) {
      return c.json(
        { error: `InvalidJsonBody: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}` },
        400,
      );
    }

    const outcome = await draftAndSubmitSeamsProposal({
      deps,
      auth,
      space: res.space,
      probeId: parsed.data.probeId,
      trajectory: parsed.data.trajectory,
      explicitProvider: parsed.data.provider,
      explicitModelId: parsed.data.modelId,
      preferredProvider: parsed.data.preferredProvider,
      preferredModelId: parsed.data.preferredModelId,
      autoSubmit: parsed.data.autoSubmit,
      timeoutMs: parsed.data.timeoutMs,
      maxActiveCharsCeiling: parsed.data.maxActiveCharsCeiling,
    });
    if (!outcome.ok) {
      return c.json(outcome.body, outcome.status);
    }
    return c.json(outcome.result, outcome.status);
  });

  app.post("/api/spaces/:spaceId/seams/proposals", async (c) => {
    const auth = c.get("auth");
    const res = resolveActiveSeamsSpace(deps, auth, c.req.param("spaceId"));
    if (!res.ok) return c.json(res.body, res.status);

    const rawBody = await readRawJsonBody(c.req.raw);
    if (!rawBody.ok) return c.json({ error: rawBody.error }, 400);
    if (rawBody.raw && typeof rawBody.raw === "object" && !Array.isArray(rawBody.raw)) {
      const rec = rawBody.raw as Record<string, unknown>;
      for (const forbiddenKey of FORBIDDEN_CLIENT_SCOPE_FIELDS) {
        if (forbiddenKey in rec) {
          return c.json(
            {
              error: "SeamsTargetValidationBlocked",
              proposal: null,
              issues: [
                {
                  index: -1,
                  code: "client_scope_override_forbidden",
                  message: `Client-supplied '${forbiddenKey}' is forbidden; call POST /seams/probe and pass server-minted 'probeId'.`,
                },
              ],
            },
            422,
          );
        }
      }
    }

    const parsed = SubmitProposalBodySchema.safeParse(rawBody.raw);
    if (!parsed.success) {
      return c.json(
        { error: `InvalidJsonBody: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}` },
        400,
      );
    }

    const secretTexts: string[] = [parsed.data.rationale];
    collectStringsFromUnknownPayload(parsed.data.patches, secretTexts);
    collectStringsFromUnknownPayload(parsed.data.supersedesTargetIds, secretTexts);
    if (hasDetectedSecretInSeamsTexts(deps, auth, res.space, secretTexts)) {
      return c.json(
        {
          error: "SecretDetectedInSeamsProposal",
          proposal: null,
          issues: [
            {
              index: -1,
              code: "secret_detected_in_proposal",
              message: "Proposal contains Vault credentials or secret patterns and cannot be persisted.",
            },
          ],
        },
        422,
      );
    }

    const botCheck = validatePlaybookBots(deps, res.space, parsed.data.contributorBotIds);
    if (!botCheck.ok) return c.json({ error: botCheck.error }, botCheck.status);

    const strictCmps = new Set<string>(listSharedSpaceCompartmentIds(deps));
    const basePolicy = deps.s2AssetRegistry?.getSnapshot().policy;
    const submitted = getSeamsStore().submitProposal({
      spaceId: res.space.id,
      compartmentId: res.space.compartmentId,
      probeId: parsed.data.probeId ?? null,
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      originTaskIds: parsed.data.originTaskIds,
      rawPatches: parsed.data.patches,
      rawSupersedesTargetIds: parsed.data.supersedesTargetIds,
      rationale: parsed.data.rationale,
      contributorBotIds: parsed.data.contributorBotIds,
      botCompartments: botCheck.botCompartments,
      supportingMemoryIds: parsed.data.supportingMemoryIds,
      strictCompartmentIds: strictCmps,
      basePolicy,
      maxActiveCharsCeiling: parsed.data.maxActiveCharsCeiling,
    });
    if (!submitted.ok) {
      return c.json({ error: "SeamsTargetValidationBlocked", proposal: null, issues: submitted.issues }, 422);
    }
    return c.json({ proposal: submitted.proposal, conflictReport: submitted.conflictReport, issues: [] }, 201);
  });

  app.post("/api/spaces/:spaceId/seams/proposals/:proposalId/replay", async (c) => {
    const auth = c.get("auth");
    const res = resolveActiveSeamsSpace(deps, auth, c.req.param("spaceId"));
    if (!res.ok) return c.json(res.body, res.status);
    const store = getSeamsStore();
    const proposalId = c.req.param("proposalId");

    let proposal;
    try {
      proposal = store.assertProposalEligibleForReplay(res.space.id, proposalId);
    } catch (err) {
      if (err instanceof SeamsStoreError) {
        if (err.code === "SeamsProposalNotFound") return c.json({ error: err.message, code: err.code }, 404);
        return c.json({ error: err.message, code: err.code }, 409);
      }
      if (err instanceof SeamsReplayGateBlockedError) {
        return c.json({ error: err.message, code: err.code }, 422);
      }
      return c.json({ error: err instanceof Error ? err.message : "SeamsReplayPrecheckFailed" }, 400);
    }

    const parsed = await parseJsonBody(c.req.raw, RunReplayBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    const suiteCheck = validateThreeTaskReplaySuite(parsed.data.tasks, proposal.originTaskIds);
    if (!suiteCheck.ok) {
      return c.json(
        { error: suiteCheck.error, requiredRoles: ["origin_failed", "adjacent_healthy", "holdout_transfer"] },
        422,
      );
    }

    const preBotCheck = validatePlaybookBots(deps, res.space, proposal.contributorBotIds);
    if (!preBotCheck.ok) return c.json({ error: preBotCheck.error }, preBotCheck.status);

    const taskTexts: string[] = [];
    for (const t of parsed.data.tasks) {
      taskTexts.push(
        t.prompt,
        ...(t.instruction ? [t.instruction] : []),
        ...t.expectedDraftMustInclude,
        ...t.expectedDraftMustExclude,
      );
    }
    if (hasDetectedSecretInSeamsTexts(deps, auth, res.space, taskTexts)) {
      return c.json({ error: "SecretDetectedInReplayTask" }, 422);
    }

    let report;
    try {
      report = await runSeamsThreeTaskDraftReplay({
        deps,
        auth,
        space: res.space,
        proposalId: proposal.id,
        contributorBotIds: proposal.contributorBotIds,
        botCompartments: preBotCheck.botCompartments,
        originTaskIds: proposal.originTaskIds,
        candidatePatches: proposal.patches,
        supersedesTargetIds: proposal.supersedesTargetIds,
        tasks: parsed.data.tasks,
        provider: parsed.data.provider,
        modelId: parsed.data.modelId,
        maxCostUsd: parsed.data.maxCostUsd ?? null,
        armTimeoutMs: parsed.data.armTimeoutMs,
      });
    } catch (err) {
      if (err instanceof UnverifiedModelPricingError || err instanceof UnrepresentableSpendCapError) {
        return c.json({ error: err.message, code: err.code }, 402);
      }
      if (err instanceof SeamsReplayProviderUnavailableError) {
        return c.json({ error: err.message, code: err.code }, 503);
      }
      throw err;
    }

    if (deps.daemonShutdownSignal?.aborted) {
      return c.json({ error: "DaemonShuttingDown", code: "DaemonShuttingDown" }, 503);
    }
    const postReplayCheck = verifyPostAwaitSeamsLiveness(
      deps,
      auth,
      res.space.id,
      res.space.compartmentId,
      proposal.contributorBotIds,
    );
    if (!postReplayCheck.ok) {
      return c.json(postReplayCheck.body, postReplayCheck.status);
    }

    try {
      const recorded = store.recordReplayEvaluation({
        spaceId: res.space.id,
        proposalId: proposal.id,
        report,
        cooldownMs: parsed.data.cooldownMs,
      });
      return c.json(
        {
          proposal: recorded.proposal,
          replayReport: report,
          updatedTargetStates: recorded.updatedTargetStates,
          ...(report.passed ? {} : { error: "SeamsReplayGateFailed" }),
        },
        report.passed ? 200 : 422,
      );
    } catch (err) {
      if (err instanceof SeamsStoreError) {
        return c.json({ error: err.message, code: err.code }, err.code === "SeamsProposalNotFound" ? 404 : 409);
      }
      if (err instanceof SeamsReplayGateBlockedError) {
        return c.json({ error: err.message, code: err.code }, 422);
      }
      return c.json({ error: err instanceof Error ? err.message : "SeamsReplayRecordFailed" }, 400);
    }
  });

  app.post("/api/spaces/:spaceId/seams/proposals/:proposalId/promote", async (c) => {
    const auth = c.get("auth");
    const res = resolveActiveSeamsSpace(deps, auth, c.req.param("spaceId"));
    if (!res.ok) return c.json(res.body, res.status);
    const parsedBody = await parseOptionalJsonBody(c.req.raw, PromoteProposalBodySchema);
    if (!parsedBody.ok) return c.json({ error: parsedBody.error }, 400);

    const store = getSeamsStore();
    const existing = store.getProposal(res.space.id, c.req.param("proposalId"));
    if (!existing) return c.json({ error: "SeamsProposalNotFound" }, 404);

    const botCheck = validatePlaybookBots(deps, res.space, existing.contributorBotIds);
    if (!botCheck.ok) return c.json({ error: botCheck.error }, botCheck.status);

    const strictCmps = new Set<string>(listSharedSpaceCompartmentIds(deps));
    const basePolicy = deps.s2AssetRegistry?.getSnapshot().policy;
    try {
      const promoted = store.promoteVerifiedProposal({
        spaceId: res.space.id,
        proposalId: existing.id,
        botCompartments: botCheck.botCompartments,
        strictCompartmentIds: strictCmps,
        maxActiveCharsCeiling: parsedBody.data.maxActiveCharsCeiling,
        basePolicy,
      });
      return c.json(promoted, 200);
    } catch (err) {
      if (err instanceof SeamsComponentConflictError) {
        return c.json({ error: err.message, code: err.code, conflictReport: err.conflictReport }, 409);
      }
      if (err instanceof SeamsReplayGateBlockedError) {
        return c.json({ error: err.message, code: err.code }, 422);
      }
      if (err instanceof SeamsStoreError) {
        return c.json({ error: err.message, code: err.code }, 404);
      }
      return c.json({ error: err instanceof Error ? err.message : "SeamsPromoteFailed" }, 400);
    }
  });

  app.post("/api/spaces/:spaceId/seams/verify-model", async (c) => {
    const auth = c.get("auth");
    const res = resolveActiveSeamsSpace(deps, auth, c.req.param("spaceId"));
    if (!res.ok) return c.json(res.body, res.status);
    const parsed = await parseJsonBody(c.req.raw, VerifyModelSwitchBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    const suiteCheck = validateThreeTaskReplaySuite(parsed.data.tasks);
    if (!suiteCheck.ok) {
      return c.json(
        { error: suiteCheck.error, requiredRoles: ["origin_failed", "adjacent_healthy", "holdout_transfer"] },
        422,
      );
    }

    const taskTexts: string[] = [];
    for (const t of parsed.data.tasks) {
      taskTexts.push(
        t.prompt,
        ...(t.instruction ? [t.instruction] : []),
        ...t.expectedDraftMustInclude,
        ...t.expectedDraftMustExclude,
      );
    }
    if (hasDetectedSecretInSeamsTexts(deps, auth, res.space, taskTexts)) {
      return c.json({ error: "SecretDetectedInReplayTask" }, 422);
    }

    const store = getSeamsStore();
    const actives = store
      .listActiveRevisions(res.space.id)
      .filter((r) => !parsed.data.targetIds || parsed.data.targetIds.includes(r.targetId));
    if (actives.length === 0) {
      return c.json({
        compatible: true,
        mode: "verified",
        verifiedTargetIds: [],
        degradedIsolatedTargetIds: [],
        rolledBackTargets: [],
        staleSkippedTargetIds: [],
        replayReport: null,
      });
    }

    const activeTargetIds = actives.map((r) => r.targetId);
    const expectedRevisions = new Map<string, number>(actives.map((r) => [r.targetId, r.revision]));
    const allContribBots = [...new Set(actives.flatMap((r) => r.contributorBotIds))];
    const preBotCheck = validatePlaybookBots(deps, res.space, allContribBots);
    if (!preBotCheck.ok) return c.json({ error: preBotCheck.error }, preBotCheck.status);
    const originTasks = parsed.data.tasks.filter((t) => t.role === "origin_failed").map((t) => t.taskId);
    let report;
    try {
      report = await runSeamsThreeTaskDraftReplay({
        deps,
        auth,
        space: res.space,
        contributorBotIds: allContribBots,
        botCompartments: preBotCheck.botCompartments,
        originTaskIds: originTasks.length > 0 ? originTasks : ["model_switch_origin"],
        candidatePatches: actives.map((r) => r.patch),
        excludeTargetIdsFromBaseline: activeTargetIds,
        tasks: parsed.data.tasks,
        provider: parsed.data.provider,
        modelId: parsed.data.modelId,
        maxCostUsd: parsed.data.maxCostUsd ?? null,
        armTimeoutMs: parsed.data.armTimeoutMs,
      });
    } catch (err) {
      if (err instanceof UnverifiedModelPricingError || err instanceof UnrepresentableSpendCapError) {
        return c.json({ error: err.message, code: err.code }, 402);
      }
      if (err instanceof SeamsReplayProviderUnavailableError) {
        return c.json({ error: err.message, code: err.code }, 503);
      }
      throw err;
    }
    if (deps.daemonShutdownSignal?.aborted) {
      return c.json({ error: "DaemonShuttingDown", code: "DaemonShuttingDown" }, 503);
    }
    const postVerifyCheck = verifyPostAwaitSeamsLiveness(
      deps,
      auth,
      res.space.id,
      res.space.compartmentId,
      allContribBots,
    );
    if (!postVerifyCheck.ok) {
      return c.json(postVerifyCheck.body, postVerifyCheck.status);
    }
    const strictCmps = new Set<string>(listSharedSpaceCompartmentIds(deps));
    const outcome = store.reconcileModelSwitchReplay({
      spaceId: res.space.id,
      compartmentId: res.space.compartmentId,
      provider: parsed.data.provider,
      modelId: parsed.data.modelId,
      targetIds: activeTargetIds,
      expectedRevisions,
      report,
      onIncompatible: parsed.data.onIncompatible,
      cooldownMs: parsed.data.cooldownMs,
      strictCompartmentIds: strictCmps,
    });
    return c.json({ ...outcome, replayReport: report });
  });

  app.post("/api/spaces/:spaceId/seams/rollback", async (c) => {
    const auth = c.get("auth");
    const res = resolveActiveSeamsSpace(deps, auth, c.req.param("spaceId"));
    if (!res.ok) return c.json(res.body, res.status);
    const parsed = await parseJsonBody(c.req.raw, RollbackTargetBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    if (!isValidSeamsTargetId(parsed.data.targetId)) {
      return c.json({ error: `InvalidSeamsTargetId: '${parsed.data.targetId}'` }, 400);
    }
    const strictCmps = new Set<string>(listSharedSpaceCompartmentIds(deps));
    const basePolicy = deps.s2AssetRegistry?.getSnapshot().policy;
    try {
      const rb = getSeamsStore().rollbackTargetRevision({
        spaceId: res.space.id,
        compartmentId: res.space.compartmentId,
        targetId: parsed.data.targetId,
        targetRevision: parsed.data.targetRevision,
        enterCooldownMs: parsed.data.enterCooldownMs,
        reason: parsed.data.reason,
        maxActiveCharsCeiling: parsed.data.maxActiveCharsCeiling,
        basePolicy,
        strictCompartmentIds: strictCmps,
      });
      return c.json(rb);
    } catch (err) {
      if (err instanceof SeamsComponentConflictError) {
        return c.json({ error: err.message, code: err.code, conflictReport: err.conflictReport }, 409);
      }
      if (err instanceof SeamsReplayGateBlockedError) return c.json({ error: err.message, code: err.code }, 422);
      if (err instanceof SeamsStoreError) {
        const status =
          err.code === "InvalidSeamsTargetId"
            ? 400
            : err.code === "SeamsRevisionRetired"
              ? 409
              : 404;
        return c.json({ error: err.message, code: err.code }, status);
      }
      return c.json({ error: err instanceof Error ? err.message : "SeamsRollbackFailed" }, 400);
    }
  });

  app.post("/api/spaces/:spaceId/seams/reconcile-correction", async (c) => {
    const auth = c.get("auth");
    const res = resolveActiveSeamsSpace(deps, auth, c.req.param("spaceId"));
    if (!res.ok) return c.json(res.body, res.status);
    const parsed = await parseJsonBody(c.req.raw, ReconcileCorrectionBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const badId = parsed.data.targetIds.find((id) => !isValidSeamsTargetId(id));
    if (badId) return c.json({ error: `InvalidSeamsTargetId: '${badId}'` }, 400);
    const strictCmps = new Set<string>(listSharedSpaceCompartmentIds(deps));
    try {
      const reconciled = getSeamsStore().reconcileUserCorrection({
        spaceId: res.space.id,
        compartmentId: res.space.compartmentId,
        targetIds: parsed.data.targetIds,
        restoreToBaseline: parsed.data.restoreToBaseline,
        keepCurrentActive: parsed.data.keepCurrentActive,
        strictCompartmentIds: strictCmps,
      });
      return c.json({ reconciled });
    } catch (err) {
      if (err instanceof SeamsStoreError) {
        return c.json({ error: err.message, code: err.code }, err.code === "InvalidSeamsTargetId" ? 400 : 404);
      }
      return c.json({ error: err instanceof Error ? err.message : "SeamsReconcileFailed" }, 400);
    }
  });

  app.get("/api/spaces/:spaceId/seams/governance", (c) => {
    const auth = c.get("auth");
    const res = resolveActiveSeamsSpace(deps, auth, c.req.param("spaceId"));
    if (!res.ok) return c.json(res.body, res.status);
    const rawCeiling = c.req.query("maxActiveCharsCeiling");
    let maxActiveCharsCeiling: number | undefined;
    if (rawCeiling !== undefined) {
      const parsedNum = Number(rawCeiling);
      if (!Number.isInteger(parsedNum) || parsedNum < 64 || parsedNum > 64_000) {
        return c.json({ error: "InvalidQueryParam: maxActiveCharsCeiling must be integer 64..64000" }, 400);
      }
      maxActiveCharsCeiling = parsedNum;
    }
    const rawQProvider = c.req.query("provider");
    const rawQModelId = c.req.query("modelId");
    let targetProvider: string | null = null;
    let targetModelId: string | null = null;
    if (rawQProvider !== undefined || rawQModelId !== undefined) {
      const qProvider = rawQProvider?.trim() ?? "";
      const qModelId = rawQModelId?.trim() ?? "";
      if (!qProvider || !qModelId) {
        return c.json(
          { error: "InvalidQueryParam: provider and modelId must both be non-empty when specified" },
          400,
        );
      }
      if (qProvider.length > 64 || qModelId.length > 160) {
        return c.json({ error: "InvalidQueryParam: provider/modelId length out of bounds" }, 400);
      }
      targetProvider = qProvider;
      targetModelId = qModelId;
    } else {
      const runtimeSettings = deps.getRuntimeModelSettings();
      const rtProv = runtimeSettings.defaultProvider?.trim() || "";
      const rtMod = runtimeSettings.defaultModelId?.trim() || "";
      const defProv = deps.defaultModel?.provider?.trim() || "";
      const defMod = deps.defaultModel?.modelId?.trim() || "";
      if (rtProv && rtMod) {
        targetProvider = rtProv;
        targetModelId = rtMod;
      } else if (defProv && defMod) {
        targetProvider = defProv;
        targetModelId = defMod;
      }
    }

    const basePolicy = deps.s2AssetRegistry?.getSnapshot().policy;
    const report = getSeamsStore().getSpaceGovernanceReport({
      spaceId: res.space.id,
      maxActiveCharsCeiling,
      basePolicy,
      targetModel: { provider: targetProvider, modelId: targetModelId },
    });
    return c.json(report);
  });

  app.post("/api/spaces/:spaceId/seams/revisions/:targetId/clear-degraded", async (c) => {
    const auth = c.get("auth");
    const res = resolveActiveSeamsSpace(deps, auth, c.req.param("spaceId"));
    if (!res.ok) return c.json(res.body, res.status);
    const targetId = safeDecodeTargetIdParam(c.req.param("targetId"));
    if (!targetId || !isValidSeamsTargetId(targetId)) {
      return c.json({ error: `InvalidSeamsTargetId: '${c.req.param("targetId")}'`, code: "InvalidSeamsTargetId" }, 400);
    }
    const parsed = await parseJsonBody(c.req.raw, ClearDegradedModelBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    try {
      const outcome = getSeamsStore().clearDegradedModel({
        spaceId: res.space.id,
        targetId,
        provider: parsed.data.provider,
        modelId: parsed.data.modelId,
        revision: parsed.data.revision,
      });
      return c.json({
        targetId,
        revision: outcome.revision.revision,
        cleared: outcome.cleared,
        degradedModels: outcome.revision.reuseScope.degradedModels,
        activeRevision: outcome.revision,
      });
    } catch (err) {
      if (err instanceof SeamsStoreError) {
        return c.json(
          { error: err.message, code: err.code },
          err.code === "InvalidSeamsTargetId" ? 400 : 404,
        );
      }
      return c.json({ error: err instanceof Error ? err.message : "SeamsClearDegradedFailed" }, 400);
    }
  });

  app.post("/api/spaces/:spaceId/seams/revisions/:targetId/pin", async (c) => {
    const auth = c.get("auth");
    const res = resolveActiveSeamsSpace(deps, auth, c.req.param("spaceId"));
    if (!res.ok) return c.json(res.body, res.status);
    const targetId = safeDecodeTargetIdParam(c.req.param("targetId"));
    if (!targetId || !isValidSeamsTargetId(targetId)) {
      return c.json({ error: `InvalidSeamsTargetId: '${c.req.param("targetId")}'`, code: "InvalidSeamsTargetId" }, 400);
    }
    const parsed = await parseJsonBody(c.req.raw, PinRevisionBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    try {
      const telemetry = getSeamsStore().setRevisionPinned({
        spaceId: res.space.id,
        targetId,
        pinned: parsed.data.pinned,
        revision: parsed.data.revision,
      });
      return c.json({ targetId, revision: telemetry.revision, pinnedByHuman: telemetry.pinnedByHuman, telemetry });
    } catch (err) {
      if (err instanceof SeamsStoreError) {
        return c.json(
          { error: err.message, code: err.code },
          err.code === "InvalidSeamsTargetId" ? 400 : 404,
        );
      }
      return c.json({ error: err instanceof Error ? err.message : "SeamsPinFailed" }, 400);
    }
  });

  app.post("/api/spaces/:spaceId/seams/reconcile-aging", async (c) => {
    const auth = c.get("auth");
    const res = resolveActiveSeamsSpace(deps, auth, c.req.param("spaceId"));
    if (!res.ok) return c.json(res.body, res.status);
    const parsed = await parseOptionalJsonBody(c.req.raw, ReconcileAgingBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    const outcome = getSeamsStore().reconcileAging({
      spaceId: res.space.id,
      dryRun: parsed.data.dryRun,
      policy: parsed.data.policy,
    });
    return c.json(outcome);
  });

  app.post("/api/spaces/:spaceId/seams/revisions/:targetId/restore-retired", async (c) => {
    const auth = c.get("auth");
    const res = resolveActiveSeamsSpace(deps, auth, c.req.param("spaceId"));
    if (!res.ok) return c.json(res.body, res.status);
    const targetId = safeDecodeTargetIdParam(c.req.param("targetId"));
    if (!targetId || !isValidSeamsTargetId(targetId)) {
      return c.json({ error: `InvalidSeamsTargetId: '${c.req.param("targetId")}'`, code: "InvalidSeamsTargetId" }, 400);
    }
    const parsed = await parseOptionalJsonBody(c.req.raw, RestoreRetiredBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);

    const store = getSeamsStore();
    const history = store.listRevisionHistory(res.space.id, targetId);
    const cand =
      parsed.data.revision !== undefined
        ? (history.find((r) => r.revision === parsed.data.revision) ?? null)
        : (history.find((r) => r.status === "retired") ??
           history.find((r) => r.status === "archived" && r.retiredAtMs !== null) ??
           null);
    if (!cand) {
      return c.json({ error: `SeamsRevisionNotFound: '${targetId}'`, code: "SeamsRevisionNotFound" }, 404);
    }
    const botCheck = validatePlaybookBots(deps, res.space, cand.contributorBotIds);
    if (!botCheck.ok) return c.json({ error: botCheck.error }, botCheck.status);

    const strictCmps = new Set<string>(listSharedSpaceCompartmentIds(deps));
    const basePolicy = deps.s2AssetRegistry?.getSnapshot().policy;
    try {
      const restored = store.restoreRetiredRevision({
        spaceId: res.space.id,
        targetId,
        revision: parsed.data.revision,
        resetOverrideCounters: parsed.data.resetOverrideCounters,
        maxActiveCharsCeiling: parsed.data.maxActiveCharsCeiling,
        basePolicy,
        strictCompartmentIds: strictCmps,
      });
      return c.json(restored);
    } catch (err) {
      if (err instanceof SeamsComponentConflictError) {
        return c.json({ error: err.message, code: err.code, conflictReport: err.conflictReport }, 409);
      }
      if (err instanceof SeamsReplayGateBlockedError) {
        return c.json({ error: err.message, code: err.code }, 422);
      }
      if (err instanceof SeamsStoreError) {
        const status =
          err.code === "InvalidSeamsTargetId"
            ? 400
            : err.code === "SeamsRevisionNotFound"
              ? 404
              : 409;
        return c.json({ error: err.message, code: err.code }, status);
      }
      return c.json({ error: err instanceof Error ? err.message : "SeamsRestoreRetiredFailed" }, 400);
    }
  });
}
