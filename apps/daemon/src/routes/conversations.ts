import crypto from "node:crypto";
import path from "node:path";
import type { Context, Hono } from "hono";
import { z } from "zod";
import { IdSchema, PERSONAL_CHAT_SPACE_ALIAS, PERSONAL_INBOX_SPACE_ID, type Space } from "../../../../packages/contracts/src/index.ts";
import { isBotCompartmentShredded, isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { isIdentifiedHumanOwner } from "../runtime/detached-runs.ts";
import { buildDetachedRunStatus } from "../s2/run-status.ts";
import { resolveOrProvisionPersonalInboxSpace } from "../s2/space-instructions.ts";
import { purgeConversationS2Artifacts } from "../s2/trajectory-store.ts";
import { mergeDetachedConversationSummaries } from "../stores/attempts.ts";
import { buildCompartmentShredded410Body } from "../stores/cursor-monotonic.ts";
import type { DaemonVariables, RouteMemoryWikiDeps, RouteSafeDaemonDeps } from "../types.ts";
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
  ): { ok: true; space: Space } | { ok: false; res: Response } => {
    const auth = c.get("auth");
    const explicitUserNamedPersonalSpace =
      rawSpaceId === PERSONAL_CHAT_SPACE_ALIAS && deps.store.getSpace(PERSONAL_CHAT_SPACE_ALIAS) !== undefined;
    if (
      !explicitUserNamedPersonalSpace &&
      (rawSpaceId === PERSONAL_CHAT_SPACE_ALIAS || rawSpaceId === PERSONAL_INBOX_SPACE_ID)
    ) {
      const personalRes = resolveOrProvisionPersonalInboxSpace(deps, auth);
      if (!personalRes.ok) {
        if (personalRes.status === 410) {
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
        return { ok: false, res: c.json({ error: personalRes.error }, personalRes.status) };
      }
      return { ok: true, space: personalRes.space };
    }
    const scope = resolveAuthorizedSpaceId(auth, rawSpaceId);
    if (!scope.ok) return { ok: false, res: c.json({ error: scope.error }, scope.status) };
    const space = deps.store.getSpace(rawSpaceId);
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
  };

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
    return c.json({
      spaceId: space.id,
      conversationId: q.conversationId ?? null,
      snapshotCursor: deps.store.getLatestCursor(),
      turns: recover && q.conversationId
        ? withTurnRecovery(deps, space, q.conversationId, actor, turns, exclusions)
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
