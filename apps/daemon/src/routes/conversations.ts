import crypto from "node:crypto";
import path from "node:path";
import type { Context, Hono } from "hono";
import { z } from "zod";
import type { S2DeliveredQueuedMessage } from "../../../../packages/cognition/src/index.ts";
import {
  IdSchema,
  PERSONAL_CHAT_SPACE_ALIAS,
  PERSONAL_INBOX_SPACE_ID,
  type Space,
  type TurnWeight,
} from "../../../../packages/contracts/src/index.ts";
import type { PreSendSecretScanner } from "../../../../packages/secrets/src/index.ts";
import {
  buildStaleRunBasisPayload,
  type captureRunBasis,
  isBotCompartmentShredded,
  isSpaceCompartmentShredded,
  validateRunBasis,
} from "../runtime/basis.ts";
import type { prepareSpaceTurnSpeaker } from "../runtime/bot-turn.ts";
import { flushConversationOutboxAtTurnBoundary, isIdentifiedHumanOwner } from "../runtime/detached-runs.ts";
import { composeSafeDeliveredTurnUserPrompt } from "../runtime/executor-turn-bridge.ts";
import type { buildTurnRedactor } from "../runtime/tools.ts";
import { buildDetachedRunStatus } from "../s2/run-status.ts";
import { sanitizeUnmountedFolderReplyText } from "../s2/context-space.ts";
import { resolveOrProvisionPersonalInboxSpace, type RuntimeS2RunConfig } from "../s2/space-instructions.ts";
import { purgeConversationS2Artifacts } from "../s2/trajectory-store.ts";
import { inspectExecutorOutputPayload, resolveSensitiveWriteFirewall } from "../security/sensitive-write-guard.ts";
import { schedulePostTurnMemoryDistill } from "../services/memory-wiki.ts";
import { mergeDetachedConversationSummaries } from "../stores/attempts.ts";
import { buildCompartmentShredded410Body } from "../stores/cursor-monotonic.ts";
import type { DaemonAuthContext, DaemonVariables, RouteMemoryWikiDeps, RouteSafeDaemonDeps } from "../types.ts";
import { withTurnRecovery, type RecoveryDeps } from "../s2/turn-recovery.ts";
import { deriveActorId, isUnrestrictedHuman, resolveAuthorizedSpaceId } from "./helpers.ts";

type ConversationRouteDeps = RecoveryDeps &
  Pick<RouteMemoryWikiDeps, "memoryStore"> &
  Partial<
    Pick<
      RouteSafeDaemonDeps,
      | "kekManager"
      | "enableDetachedRuns"
      | "noteStore"
      | "getRedactorForSpace"
      | "redactor"
      | "outboxDeliveryStore"
      | "brainExecutorSessions"
      | "activeWorkStore"
      | "nowMs"
    >
  >;

const CreateSpaceConversationBodySchema = z
  .object({
    id: IdSchema.optional(),
    conversationId: IdSchema.optional(),
    title: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

function parseTurnsQuery(
  c: Context<{ Variables: DaemonVariables }>,
):
  | { ok: true; conversationId?: string; limit: number; beforeMs?: number }
  | { ok: false; error: string } {
  const rawConv = c.req.query("conversationId");
  let conversationId: string | undefined;
  if (rawConv !== undefined && rawConv.length > 0) {
    const parsedConv = IdSchema.safeParse(rawConv);
    if (!parsedConv.success) return { ok: false, error: "InvalidConversationId" };
    conversationId = parsedConv.data;
  }

  const rawLimit = c.req.query("limit");
  let limit = 50;
  if (rawLimit !== undefined && rawLimit.length > 0) {
    if (!/^\d+$/.test(rawLimit)) {
      return { ok: false, error: "InvalidLimit: limit must be an integer between 1 and 200" };
    }
    const n = Number(rawLimit);
    if (!Number.isSafeInteger(n) || n < 1 || n > 200) {
      return { ok: false, error: "InvalidLimit: limit must be an integer between 1 and 200" };
    }
    limit = n;
  }

  const rawBefore = c.req.query("beforeMs");
  let beforeMs: number | undefined;
  if (rawBefore !== undefined && rawBefore.length > 0) {
    if (!/^\d+$/.test(rawBefore)) {
      return { ok: false, error: "InvalidBeforeMs: beforeMs must be a non-negative integer" };
    }
    const n = Number(rawBefore);
    if (!Number.isSafeInteger(n) || n < 0) {
      return { ok: false, error: "InvalidBeforeMs: beforeMs out of safe integer range" };
    }
    beforeMs = n;
  }

  return { ok: true, conversationId, limit, beforeMs };
}

function collectSpaceHistoryExclusions(deps: ConversationRouteDeps): {
  excludedBotIds: Set<string>;
  excludedCompartmentIds: Set<string>;
} {
  const excludedBotIds = new Set<string>();
  const excludedCompartmentIds = new Set<string>();
  for (const bot of deps.store.bots.listBots({ includeArchived: true })) {
    if (isBotCompartmentShredded(deps, bot)) {
      excludedBotIds.add(bot.id);
      excludedCompartmentIds.add(bot.compartmentId);
    }
  }
  for (const sp of deps.store.listSpaces({ includeArchived: true })) {
    if (isSpaceCompartmentShredded(deps, sp)) {
      excludedCompartmentIds.add(sp.compartmentId);
    }
  }
  for (const p of deps.store.listPendingShredCompartments()) {
    excludedCompartmentIds.add(p.compartmentId);
  }
  return { excludedBotIds, excludedCompartmentIds };
}

export type PersonalSpaceResolveDeps = Pick<ConversationRouteDeps, "kernel" | "store" | "memoryStore" | "kekManager">;

/**
 * Maps `"personal"` (when no explicit user Space with id `"personal"` exists) or `"spc_personal_inbox"`
 * to the lazily-provisioned hidden personal inbox Space (`spc_personal_inbox`).
 */
export function resolvePersonalOrExplicitSpaceId(
  deps: PersonalSpaceResolveDeps,
  auth: DaemonVariables["auth"],
  rawSpaceId: string,
): { ok: true; spaceId: string; provisionedSpace?: Space } | { ok: false; status: 403 | 410; error: string } {
  const explicitUserNamedPersonalSpace =
    rawSpaceId === PERSONAL_CHAT_SPACE_ALIAS && deps.store.getSpace(PERSONAL_CHAT_SPACE_ALIAS) !== undefined;
  if (
    !explicitUserNamedPersonalSpace &&
    (rawSpaceId === PERSONAL_CHAT_SPACE_ALIAS || rawSpaceId === PERSONAL_INBOX_SPACE_ID)
  ) {
    const personalRes = resolveOrProvisionPersonalInboxSpace(deps, auth);
    if (!personalRes.ok) return personalRes;
    return { ok: true, spaceId: personalRes.space.id, provisionedSpace: personalRes.space };
  }
  return { ok: true, spaceId: rawSpaceId };
}

export function resolvePersonalOrAuthorizedSpace(
  c: {
    get: (name: "auth") => DaemonVariables["auth"];
    json: (body: unknown, status?: 403 | 404 | 410) => Response;
  },
  deps: PersonalSpaceResolveDeps,
  rawSpaceId: string,
): { ok: true; space: Space } | { ok: false; res: Response } {
  const auth = c.get("auth");
  const resolvedId = resolvePersonalOrExplicitSpaceId(deps, auth, rawSpaceId);
  if (!resolvedId.ok) {
    if (resolvedId.status === 410) {
      return {
        ok: false,
        res: c.json(
          buildCompartmentShredded410Body({
            compartmentId: "cmp_personal_spc_personal_inbox",
            shreddedSpaceId: PERSONAL_INBOX_SPACE_ID,
            snapshotCursor: deps.store.getLatestCursor(),
          }),
          410,
        ),
      };
    }
    return { ok: false, res: c.json({ error: resolvedId.error }, resolvedId.status) };
  }
  if (resolvedId.provisionedSpace) {
    return { ok: true, space: resolvedId.provisionedSpace };
  }
  const scope = resolveAuthorizedSpaceId(auth, resolvedId.spaceId);
  if (!scope.ok) return { ok: false, res: c.json({ error: scope.error }, scope.status) };
  const space = deps.store.getSpace(resolvedId.spaceId);
  if (!space) return { ok: false, res: c.json({ error: "SpaceNotFound" }, 404) };
  if (isSpaceCompartmentShredded(deps, space)) {
    return {
      ok: false,
      res: c.json(
        buildCompartmentShredded410Body({
          compartmentId: space.compartmentId,
          shreddedSpaceId: space.id,
          snapshotCursor: deps.store.getLatestCursor(),
        }),
        410,
      ),
    };
  }
  return { ok: true, space };
}

/**
 * Registers persisted chat history & conversation management routes for both Spaces and Bot 1v1 chats.
 */
export function registerConversationRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: ConversationRouteDeps,
): void {
  const resolveTargetSpace = (
    c: Context<{ Variables: DaemonVariables }>,
    rawSpaceId: string,
  ): { ok: true; space: Space } | { ok: false; res: Response } => resolvePersonalOrAuthorizedSpace(c, deps, rawSpaceId);

  // --- Space Conversations & Turns ---
  app.get("/api/spaces/:id/conversations", (c) => {
    const auth = c.get("auth");
    const resolved = resolveTargetSpace(c, c.req.param("id"));
    if (!resolved.ok) return resolved.res;
    const { space } = resolved;
    const exclusions = collectSpaceHistoryExclusions(deps);
    const persisted = deps.store.listSpaceConversations(space.id, exclusions);
    const actor = deriveActorId(auth);
    const detached =
      deps.enableDetachedRuns === true &&
      deps.store.attempts.isDetachedStorageEnabled() &&
      isUnrestrictedHuman(auth) &&
      isIdentifiedHumanOwner(actor) &&
      space.spaceKind === "personal" &&
      space.status === "active" &&
      space.lifecycleState === "active" &&
      space.archivedAtMs === null
        ? deps.store.attempts.listDetachedConversationSummariesForOwner({
            spaceId: space.id,
            ownerActorId: actor,
            limit: 200,
          })
        : [];
    const conversations = mergeDetachedConversationSummaries(persisted, detached);
    return c.json({ spaceId: space.id, conversations });
  });

  app.post("/api/spaces/:id/conversations", async (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: creating conversations requires human authority" }, 403);
    }
    const resolved = resolveTargetSpace(c, c.req.param("id"));
    if (!resolved.ok) return resolved.res;
    const { space } = resolved;
    if (space.lifecycleState === "archived") {
      return c.json({ error: `SpaceArchived: wake space '${space.id}' first` }, 409);
    }
    let rawBody: unknown = {};
    const rawText = await c.req.raw.text();
    if (rawText.trim().length > 0) {
      try {
        rawBody = JSON.parse(rawText);
      } catch {
        return c.json({ error: "InvalidJsonBody" }, 400);
      }
    }
    const parsed = CreateSpaceConversationBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return c.json({ error: `ValidationError: ${issue?.path.join(".") || "body"} ${issue?.message ?? "invalid"}` }, 400);
    }
    const conversationId = parsed.data.conversationId ?? parsed.data.id ?? `conv_${crypto.randomUUID()}`;
    const createdAtMs = deps.nowMs ? deps.nowMs() : Date.now();
    const effectiveTitle = parsed.data.title ?? "新对话";
    return c.json(
      {
        ok: true,
        spaceId: space.id,
        conversationId,
        title: effectiveTitle,
        createdAtMs,
        conversation: {
          id: conversationId,
          spaceId: space.id,
          title: effectiveTitle,
          createdAtMs,
          updatedAtMs: createdAtMs,
          turnCount: 0,
        },
      },
      201,
    );
  });

  app.get("/api/spaces/:id/turns", (c) => {
    const resolved = resolveTargetSpace(c, c.req.param("id"));
    if (!resolved.ok) return resolved.res;
    const { space } = resolved;
    const q = parseTurnsQuery(c);
    if (!q.ok) return c.json({ error: q.error }, 400);
    const exclusions = collectSpaceHistoryExclusions(deps);
    const turns = deps.store.listSpaceTurnsPaginated(space.id, {
      conversationId: q.conversationId,
      limit: q.limit,
      beforeMs: q.beforeMs,
      ...exclusions,
    });
    const auth = c.get("auth");
    const actor = deriveActorId(auth);
    const recover = c.req.query("includeRecovery") === "1" && isUnrestrictedHuman(auth) &&
      actor !== "human:unknown" && actor !== "human:anonymous";
    const includeRuns =
      c.req.query("includeRunStatus") === "1" &&
      deps.enableDetachedRuns === true &&
      deps.store.attempts.isDetachedStorageEnabled() &&
      Boolean(deps.noteStore && deps.getRedactorForSpace && deps.redactor) &&
      isUnrestrictedHuman(auth) &&
      isIdentifiedHumanOwner(actor) &&
      space.spaceKind === "personal" &&
      space.status === "active" &&
      space.lifecycleState === "active" &&
      space.archivedAtMs === null;
    const runs = includeRuns
      ? deps.store.attempts
          .listDetachedRunsForOwner({
            spaceId: space.id,
            ownerActorId: actor,
            conversationId: q.conversationId,
            limit: q.limit,
          })
          .map((attempt) =>
            buildDetachedRunStatus(
              {
                dataDir: deps.dataDir,
                kernel: deps.kernel,
                store: deps.store,
                envelopeStore: deps.envelopeStore,
                noteStore: deps.noteStore!,
                getRedactorForSpace: deps.getRedactorForSpace!,
                redactor: deps.redactor!,
              },
              space,
              attempt,
            ),
          )
      : undefined;
    const includeTrace =
      c.req.query("includeTrace") === "1" ||
      c.req.query("includeRunStatus") === "1" ||
      space.id === PERSONAL_INBOX_SPACE_ID;
    return c.json({
      spaceId: space.id,
      conversationId: q.conversationId ?? null,
      snapshotCursor: deps.store.getLatestCursor(),
      turns: recover && q.conversationId
        ? withTurnRecovery(deps, space, q.conversationId, actor, turns, exclusions, { includeTrace })
        : turns,
      ...(runs !== undefined ? { runs } : {}),
    });
  });

  app.delete("/api/spaces/:id/conversations/:convId", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: deleting conversations requires human authority" }, 403);
    }
    const resolved = resolveTargetSpace(c, c.req.param("id"));
    if (!resolved.ok) return resolved.res;
    const { space } = resolved;
    const convId = c.req.param("convId");
    if (!IdSchema.safeParse(convId).success) return c.json({ error: "InvalidConversationId" }, 400);

    const { deletedTurns, deletedTurnIds } = deps.store.deleteSpaceConversationWithTurnIds(space.id, convId);
    purgeConversationS2Artifacts({
      dataDir: deps.dataDir,
      kernel: deps.kernel,
      compartmentId: space.compartmentId,
      conversationId: convId,
      deletedTurnIds,
    });
    deps.store.attempts.purgeByConversation(space.id, convId);
    deps.outboxDeliveryStore?.purgeByConversation(space.id, convId);
    deps.brainExecutorSessions?.purgeByConversation(space.id, convId, path.join(deps.dataDir, "artifacts"));
    deps.activeWorkStore?.purgeByConversation(space.id, convId);
    deps.store.emitEvent({
      type: "conversation.deleted",
      spaceId: space.id,
      entityId: convId,
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: { scope: "space", deletedTurns },
    });
    return c.json({ deleted: true, spaceId: space.id, conversationId: convId, deletedTurns });
  });

  app.delete("/api/spaces/:id/conversations/:convId/turns", (c) => {
    const auth = c.get("auth");
    if (!auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: truncating conversation turns requires human authority" }, 403);
    }
    const resolved = resolveTargetSpace(c, c.req.param("id"));
    if (!resolved.ok) return resolved.res;
    const { space } = resolved;
    const convId = c.req.param("convId");
    if (!IdSchema.safeParse(convId).success) return c.json({ error: "InvalidConversationId" }, 400);

    const rawFromTurnId = (c.req.query("fromTurnId") ?? "").replace(/:user$/, "").trim();
    if (!rawFromTurnId || !IdSchema.safeParse(rawFromTurnId).success) {
      return c.json({ error: "InvalidFromTurnId" }, 400);
    }

    const { deletedTurns, deletedTurnIds, remainingTurns } =
      deps.store.truncateSpaceConversationFromTurn(space.id, convId, rawFromTurnId);

    if (deletedTurnIds.length > 0) {
      purgeConversationS2Artifacts({
        dataDir: deps.dataDir,
        kernel: deps.kernel,
        compartmentId: space.compartmentId,
        conversationId: convId,
        deletedTurnIds,
        preserveSurvivingTraces: remainingTurns > 0,
      });
      if (remainingTurns === 0) {
        deps.store.attempts.purgeByConversation(space.id, convId);
        deps.outboxDeliveryStore?.purgeByConversation(space.id, convId);
        deps.brainExecutorSessions?.purgeByConversation(
          space.id,
          convId,
          path.join(deps.dataDir, "artifacts"),
        );
        deps.activeWorkStore?.purgeByConversation(space.id, convId);
      }
    }

    return c.json({
      truncated: true,
      spaceId: space.id,
      conversationId: convId,
      fromTurnId: rawFromTurnId,
      deletedTurns,
      remainingTurns,
    });
  });

  // --- Bot 1v1 Direct Conversations & Turns ---
  app.get("/api/bots/:id/conversations", (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json(
        { error: "SovereignGateDenied: listing bot 1v1 conversations requires unrestricted human authority" },
        403,
      );
    }
    const bot = deps.store.bots.getBot(c.req.param("id"));
    if (!bot) return c.json({ error: "BotNotFound" }, 404);
    if (isBotCompartmentShredded(deps, bot)) {
      return c.json(
        buildCompartmentShredded410Body({
          compartmentId: bot.compartmentId,
          shreddedBotId: bot.id,
          snapshotCursor: deps.store.getLatestCursor(),
        }),
        410,
      );
    }
    const conversations = deps.store.listBotConversations(bot.id);
    return c.json({ botId: bot.id, conversations });
  });

  app.get("/api/bots/:id/turns", (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json(
        { error: "SovereignGateDenied: listing bot 1v1 turns requires unrestricted human authority" },
        403,
      );
    }
    const bot = deps.store.bots.getBot(c.req.param("id"));
    if (!bot) return c.json({ error: "BotNotFound" }, 404);
    if (isBotCompartmentShredded(deps, bot)) {
      return c.json(
        buildCompartmentShredded410Body({
          compartmentId: bot.compartmentId,
          shreddedBotId: bot.id,
          snapshotCursor: deps.store.getLatestCursor(),
        }),
        410,
      );
    }
    const q = parseTurnsQuery(c);
    if (!q.ok) return c.json({ error: q.error }, 400);
    const exclusions = collectSpaceHistoryExclusions(deps);
    const turns = deps.store.listBotTurnsPaginated(bot.id, {
      conversationId: q.conversationId,
      limit: q.limit,
      beforeMs: q.beforeMs,
      ...exclusions,
    });
    return c.json({
      botId: bot.id,
      conversationId: q.conversationId ?? null,
      turns,
    });
  });

  app.delete("/api/bots/:id/conversations/:convId", (c) => {
    if (!isUnrestrictedHuman(c.get("auth"))) {
      return c.json(
        { error: "SovereignGateDenied: deleting bot 1v1 conversations requires unrestricted human authority" },
        403,
      );
    }
    const bot = deps.store.bots.getBot(c.req.param("id"));
    if (!bot) return c.json({ error: "BotNotFound" }, 404);
    if (isBotCompartmentShredded(deps, bot)) {
      return c.json(
        buildCompartmentShredded410Body({
          compartmentId: bot.compartmentId,
          shreddedBotId: bot.id,
          snapshotCursor: deps.store.getLatestCursor(),
        }),
        410,
      );
    }
    const convId = c.req.param("convId");
    if (!IdSchema.safeParse(convId).success) return c.json({ error: "InvalidConversationId" }, 400);

    const { deletedTurns, deletedTurnIds } = deps.store.deleteBotConversationWithTurnIds(bot.id, convId);
    purgeConversationS2Artifacts({
      dataDir: deps.dataDir,
      kernel: deps.kernel,
      compartmentId: bot.compartmentId,
      conversationId: convId,
      deletedTurnIds,
    });
    deps.store.emitEvent({
      type: "conversation.deleted",
      spaceId: null,
      entityId: convId,
      authorityEpoch: deps.kernel.getAuthorityEpoch(),
      payload: { scope: "bot", botId: bot.id, deletedTurns },
    });
    return c.json({ deleted: true, botId: bot.id, conversationId: convId, deletedTurns });
  });
}

type PreparedTurnSpeaker = Extract<ReturnType<typeof prepareSpaceTurnSpeaker>, { ok: true }>["prepared"];

export function commitSpaceRuntimeTurnIfBasisValid(params: {
  deps: RouteSafeDaemonDeps;
  auth: DaemonAuthContext;
  actorId: string;
  space: Space;
  runBasis: ReturnType<typeof captureRunBasis>;
  turnId: string;
  conversationId: string;
  turnWeight: TurnWeight;
  prompt: string;
  canCallModel: boolean;
  provider?: string;
  modelId?: string;
  prepared: PreparedTurnSpeaker;
  turnRedactor: ReturnType<typeof buildTurnRedactor>;
  scannerToUse: PreSendSecretScanner;
  memoryCitations: Parameters<RouteSafeDaemonDeps["store"]["recordChatTurn"]>[0]["citations"];
  mountedToolCount: number;
  estimatedToolSchemaTokens: number;
  reflection: { triggeredFlips: readonly unknown[]; budgetExhausted?: boolean } | null;
  spaceHandoffCommit: () => void;
  s2RunConfig: RuntimeS2RunConfig;
  acceptedAttemptId: string | null;
  mode: "model" | "local_context_only";
  replyText: string;
  deliveredQueuedMessages?: readonly S2DeliveredQueuedMessage[];
  suspendedFiberId?: string | null;
  turnUsage?: { readonly inputTokens?: number; readonly outputTokens?: number } | null;
  effectiveTurnConfig?: RuntimeS2RunConfig;
  settledModel?: { readonly provider?: string | null; readonly modelId?: string | null };
}): { ok: true; safeReply: string } | { ok: false; stalePayload: Record<string, unknown> } {
  const {
    deps, auth, actorId, space, runBasis, turnId, conversationId, turnWeight, prompt, canCallModel,
    provider, modelId, prepared, turnRedactor, scannerToUse, memoryCitations, mountedToolCount,
    estimatedToolSchemaTokens, reflection, spaceHandoffCommit, s2RunConfig, acceptedAttemptId,
    mode, replyText, deliveredQueuedMessages, suspendedFiberId, turnUsage, effectiveTurnConfig, settledModel,
  } = params;
  const check = validateRunBasis(deps, runBasis);
  if (!check.ok) {
    return { ok: false, stalePayload: buildStaleRunBasisPayload(runBasis, check) };
  }
  const committedProvider = canCallModel ? (settledModel?.provider ?? provider ?? null) : null;
  const committedModelId = canCallModel ? (settledModel?.modelId ?? modelId ?? null) : null;
  const activeSeamsCfg = effectiveTurnConfig ?? s2RunConfig;
  const safePrompt = turnRedactor.redactText(prompt);
  const writeFirewall = resolveSensitiveWriteFirewall(deps, auth, space);
  const composedUserTurn = composeSafeDeliveredTurnUserPrompt({
    initialPrompt: safePrompt,
    deliveredMessages: deliveredQueuedMessages,
    expectedActorId: actorId,
    authorizedRedactor: turnRedactor.executorRedactor,
    outboundRedactor: deps.redactor,
    firewall: writeFirewall,
    scanner: scannerToUse,
  });
  const recordedUserPrompt = composedUserTurn.userPrompt;
  let safeReply = sanitizeUnmountedFolderReplyText(turnRedactor.redactText(replyText));
  const replyGuard = inspectExecutorOutputPayload({
    firewall: writeFirewall,
    scanner: scannerToUse,
    texts: [safeReply],
  });
  if (replyGuard.action !== "allow") {
    safeReply = replyGuard.scrubbedText;
    try {
      deps.store.emitEvent({
        type: "secret.scan_blocked",
        spaceId: space.id,
        authorityEpoch: runBasis.authorityEpoch,
        payload: {
          source: "executor_output",
          harness: mode,
          findingCount: replyGuard.findings.length,
          kinds: replyGuard.findings.map((f) => f.kind),
        },
      });
    } catch { /* best-effort audit */ }
  }
  const safeCitations = turnRedactor.redactUnknown(memoryCitations);
  deps.store.recordChatTurn({
    id: turnId,
    spaceId: space.id,
    compartmentId: space.compartmentId,
    conversationId,
    turnWeight,
    userPrompt: recordedUserPrompt,
    assistantReply: safeReply,
    provider: committedProvider,
    modelId: committedModelId,
    speaker: prepared.speaker,
    mode,
    citations: safeCitations,
  });
  deps.store.emitEvent({
    type: "runtime.turn",
    spaceId: space.id,
    entityId: turnId,
    authorityEpoch: runBasis.authorityEpoch,
    payload: {
      turnWeight,
      mode,
      speaker: prepared.speaker,
      autoAttachedBot: prepared.autoAttached,
      mountedToolCount,
      estimatedToolSchemaTokens,
      flipCount: reflection?.triggeredFlips.length ?? 0,
      ...(reflection?.budgetExhausted ? { budgetExhausted: true } : {}),
    },
  });
  spaceHandoffCommit();
  if (mode === "model" && !suspendedFiberId && auth.isHuman === true && prepared.bot === null && deps.seamsStore) {
    try {
      deps.seamsStore.recordTurnTelemetry({
        spaceId: space.id,
        compartmentId: space.compartmentId,
        appliedRevisions: activeSeamsCfg.appliedSeamsRevisions ?? [],
        excludedDegradedTargetIds: activeSeamsCfg.excludedDegradedSeamsTargetIds ?? [],
        inputTokens: turnUsage?.inputTokens ?? 0,
        outputTokens: turnUsage?.outputTokens ?? 0,
      });
    } catch { /* non-fatal SEAMS utility telemetry */ }
  }
  if (!suspendedFiberId) {
    schedulePostTurnMemoryDistill(deps, {
      spaceId: space.id,
      compartmentId: space.compartmentId,
      conversationId,
      turnId,
      userPrompt: safePrompt,
      ...(composedUserTurn.deliveredMessages.length > 0
        ? { deliveredQueuedMessages: composedUserTurn.deliveredMessages }
        : {}),
      assistantReply: safeReply,
      auth,
      speakerKind: prepared.kind,
      allowBackgroundModelDistill: mode === "model",
      ...(mode === "model" && committedProvider && committedModelId
        ? { turnProvider: committedProvider, turnModelId: committedModelId }
        : {}),
      ...(prepared.memoryCtx.targetRef ? { trustedTargetRefs: [prepared.memoryCtx.targetRef] } : {}),
      ...(prepared.memoryCtx.timeZone ? { timeZone: prepared.memoryCtx.timeZone } : {}),
      runBasis,
    });
  }
  if (acceptedAttemptId === null) {
    flushConversationOutboxAtTurnBoundary({
      deps,
      outbox: deps.outboxDeliveryStore,
      spaceId: space.id,
      conversationId,
    });
  }
  return { ok: true, safeReply };
}
