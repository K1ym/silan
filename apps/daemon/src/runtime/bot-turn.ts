import {
  buildBotSystemFraming,
  buildSpeakerAttribution,
  normalizeIanaTimeZone,
  resolveTurnSpeaker,
} from "../../../../packages/cognition/src/index.ts";
import {
  attenuateBotDisclosurePolicy,
  PERSONAL_CHAT_SPACE_ALIAS,
  PERSONAL_INBOX_COMPARTMENT_ID,
  PERSONAL_INBOX_SPACE_ID,
  PERSONAL_INBOX_SYSTEM_TAG,
  type Bot,
  type BotDisclosurePolicy,
  type MemoryCallerMode,
  type Space,
  type SpaceBot,
  type SpeakerAttribution,
} from "../../../../packages/contracts/src/index.ts";
import {
  normalizeMemoryTargetRef,
  type MemoryAccessContext,
} from "../../../../packages/memory/src/index.ts";
import { scrubSecretPatterns } from "../../../../packages/secrets/src/index.ts";
import { deriveActorId, isReservedCompartmentId, isUnrestrictedHuman, resolveAuthorizedSpaceId } from "../routes/helpers.ts";
import { resolveCognitionQueries } from "../stores/cognition-queries.ts";
import { isBotCompartmentShredded, isCompartmentShreddedAnywhere, isSpaceCompartmentShredded } from "./basis.ts";
import { getCallerSpaceScanner } from "./tools.ts";
import { enforceSharedSpacePolicy, getSharedSpaceStrictCompartment } from "../security/shared-space-policy.ts";
import type {
  AuthSecurityDeps,
  CognitionRuntimeDeps,
  DaemonAuthContext,
  RouteMemoryWikiDeps,
  RouteStorageCoreDeps,
} from "../types.ts";

type ExclusionDeps = Pick<RouteStorageCoreDeps, "store"> & Pick<RouteMemoryWikiDeps, "memoryStore">;
type MemoryReadAccessDeps = Pick<RouteStorageCoreDeps, "kernel" | "store"> & Pick<RouteMemoryWikiDeps, "memoryStore">;
type PrepareSpeakerDeps = Pick<RouteStorageCoreDeps, "kernel" | "store"> &
  Pick<RouteMemoryWikiDeps, "memoryStore"> &
  Pick<AuthSecurityDeps, "getRedactorForAuth" | "getRedactorForSpace" | "getScannerForSpace" | "scanner"> &
  Pick<CognitionRuntimeDeps, "defaultModel">;
type DisclosedCompartmentDeps = Pick<RouteMemoryWikiDeps, "memoryStore" | "cognitionQueries">;

export interface PreparedSpaceTurnSpeaker {
  kind: "silan" | "bot";
  bot: Bot | null;
  spaceBot: SpaceBot | null;
  autoAttached: boolean;
  matchedMention?: string;
  mentions: string[];
  speaker: SpeakerAttribution;
  memoryCtx: MemoryAccessContext;
  botFraming: string | null;
  effectiveProvider?: string;
  effectiveModelId?: string;
  effectiveDisclosure: BotDisclosurePolicy | null;
}

/**
 * Collects live memory exclusions across ALL callers:
 * - Always excludes every shredded & Hold-gated `ShredPending` compartment (Spaces, Bots, global)
 *   AND every shredded / `ShredPending` Bot ID (blocking `scope: "botInSpace"` rows inside Space compartments).
 * - When `callerMode === "silan_brain"`, also excludes `!shareWithBrain` Bot compartments.
 */
export function collectLiveMemoryExclusions(
  deps: ExclusionDeps,
  opts?: { callerMode?: MemoryCallerMode },
): { excludedCompartmentIds?: string[]; excludedBotIds?: string[] } {
  const excludedState = deps.store.collectExcludedState();
  const cmpSet = new Set<string>(excludedState.compartmentIds);
  const botSet = new Set<string>(excludedState.botIds);

  for (const p of deps.store.listPendingShredCompartments()) {
    cmpSet.add(p.compartmentId);
  }
  for (const sp of deps.store.listSpaces({ includeArchived: true })) {
    if (isSpaceCompartmentShredded(deps, sp)) {
      cmpSet.add(sp.compartmentId);
    }
  }
  for (const bot of deps.store.bots.listBots({ includeArchived: true })) {
    if (isBotCompartmentShredded(deps, bot)) {
      cmpSet.add(bot.compartmentId);
      botSet.add(bot.id);
    }
  }
  if (opts?.callerMode === "silan_brain") {
    for (const cmpId of deps.store.bots.getExcludedBotCompartmentIds()) {
      cmpSet.add(cmpId);
    }
  }
  return {
    excludedCompartmentIds: cmpSet.size > 0 ? [...cmpSet] : undefined,
    excludedBotIds: botSet.size > 0 ? [...botSet] : undefined,
  };
}

/**
 * Collects all compartment IDs that must be excluded from TensionCard retrieval:
 * - shredded & Hold-gated `ShredPending` compartments (spaces, bots, global)
 * - archived or dropped spaces (formalized forgetting)
 * - Bot private compartments (`cmp_bot_*`)
 * - clean-room isolated run compartments (`cmp_isolated_*`)
 */
export function collectExcludedTensionCompartmentIds(
  deps: ExclusionDeps,
  opts?: { includeArchived?: boolean; includeSharedSpaceId?: string | null },
): string[] {
  const excluded = new Set<string>(collectLiveMemoryExclusions(deps).excludedCompartmentIds ?? []);
  for (const sp of deps.store.listSpaces({ includeArchived: true })) {
    if (
      sp.status === "dropped" ||
      (!opts?.includeArchived && sp.lifecycleState === "archived") ||
      (sp.spaceKind === "shared" && sp.id !== opts?.includeSharedSpaceId)
    ) {
      excluded.add(sp.compartmentId);
    }
  }
  for (const bot of deps.store.bots.listBots({ includeArchived: true })) {
    excluded.add(bot.compartmentId);
  }
  for (const cmpId of deps.store.isolated.listAllIsolatedCompartmentIds()) {
    if (cmpId) excluded.add(cmpId);
  }
  return [...excluded];
}

function isGlobalChatMemorySharingEnabled(deps: Pick<RouteStorageCoreDeps, "store">): boolean {
  if (typeof deps.store.readRuntimeModelSettings !== "function") return true;
  try {
    return deps.store.readRuntimeModelSettings().shareGlobalChatMemoryWithSpaces !== false;
  } catch {
    return true;
  }
}

function applyPersonalGlobalChatMemoryPolicy(params: {
  readonly deps: ExclusionDeps;
  readonly unrestricted: boolean;
  readonly isBotCaller: boolean;
  readonly space: Space | null;
  readonly spaceId: string | null;
  readonly contextSpace?: Space | null;
  readonly contextSpaceId?: string | null;
  readonly baseExcludedCompartmentIds?: readonly string[];
  readonly baseDisclosedCompartmentIds?: readonly string[];
}): {
  readonly excludedCompartmentIds?: string[];
  readonly grantedCompartmentIds?: readonly string[];
} {
  const excludedSet = new Set<string>(params.baseExcludedCompartmentIds ?? []);
  if (!params.unrestricted) {
    return {
      excludedCompartmentIds: excludedSet.size > 0 ? [...excludedSet] : undefined,
      grantedCompartmentIds: undefined,
    };
  }
  const grantedSet = new Set<string>(params.baseDisclosedCompartmentIds ?? []);
  const isShared = params.space?.spaceKind === "shared";
  if (isShared || params.isBotCaller || !params.spaceId) {
    return {
      excludedCompartmentIds: excludedSet.size > 0 ? [...excludedSet] : undefined,
      grantedCompartmentIds: grantedSet.size > 0 ? [...grantedSet] : undefined,
    };
  }
  const isPersonalTarget =
    params.space !== null
      ? params.space.spaceKind === "personal" &&
        params.space.lifecycleState === "active" &&
        params.space.status === "active" &&
        !isSpaceCompartmentShredded(params.deps, params.space)
      : params.spaceId === PERSONAL_INBOX_SPACE_ID &&
        !isCompartmentShreddedAnywhere(params.deps, PERSONAL_INBOX_COMPARTMENT_ID);
  if (!isPersonalTarget) {
    return {
      excludedCompartmentIds: excludedSet.size > 0 ? [...excludedSet] : undefined,
      grantedCompartmentIds: grantedSet.size > 0 ? [...grantedSet] : undefined,
    };
  }

  const shareGlobalChatMemory = isGlobalChatMemorySharingEnabled(params.deps);
  const isInboxTurn =
    params.spaceId === PERSONAL_INBOX_SPACE_ID || Boolean(params.space?.tags.includes(PERSONAL_INBOX_SYSTEM_TAG));
  const inboxSpace = params.deps.store.getSpace(PERSONAL_INBOX_SPACE_ID);
  const inboxShredded =
    excludedSet.has(PERSONAL_INBOX_COMPARTMENT_ID) ||
    isCompartmentShreddedAnywhere(params.deps, PERSONAL_INBOX_COMPARTMENT_ID) ||
    Boolean(inboxSpace && isSpaceCompartmentShredded(params.deps, inboxSpace));

  if (!shareGlobalChatMemory) {
    if (!isInboxTurn && !(params.baseDisclosedCompartmentIds ?? []).includes(PERSONAL_INBOX_COMPARTMENT_ID)) {
      excludedSet.add(PERSONAL_INBOX_COMPARTMENT_ID);
    }
    return {
      excludedCompartmentIds: excludedSet.size > 0 ? [...excludedSet] : undefined,
      grantedCompartmentIds: grantedSet.size > 0 ? [...grantedSet] : undefined,
    };
  }

  if (!isInboxTurn) {
    if (!inboxShredded) {
      grantedSet.add(PERSONAL_INBOX_COMPARTMENT_ID);
    }
  } else {
    const candidateCtx =
      params.contextSpace ??
      (params.contextSpaceId && params.contextSpaceId !== PERSONAL_CHAT_SPACE_ALIAS && params.contextSpaceId !== PERSONAL_INBOX_SPACE_ID
        ? (params.deps.store.getSpace(params.contextSpaceId) ?? null)
        : null);
    if (
      candidateCtx &&
      candidateCtx.id !== PERSONAL_INBOX_SPACE_ID &&
      !candidateCtx.tags.includes(PERSONAL_INBOX_SYSTEM_TAG) &&
      candidateCtx.spaceKind === "personal" &&
      candidateCtx.lifecycleState === "active" &&
      candidateCtx.status === "active" &&
      candidateCtx.archivedAtMs === null &&
      !isSpaceCompartmentShredded(params.deps, candidateCtx) &&
      !excludedSet.has(candidateCtx.compartmentId)
    ) {
      grantedSet.add(candidateCtx.compartmentId);
    }
  }

  return {
    excludedCompartmentIds: excludedSet.size > 0 ? [...excludedSet] : undefined,
    grantedCompartmentIds: grantedSet.size > 0 ? [...grantedSet] : undefined,
  };
}

/**
 * Shared fail-closed authorization & disclosure builder for all memory read endpoints
 * (`GET/POST /api/memory/window`, `POST /api/memory/search`, `GET /api/memory/:id`, `/evidence`).
 */
export function resolveMemoryReadAccess(
  deps: MemoryReadAccessDeps,
  auth: DaemonAuthContext,
  params: {
    spaceId?: string | null;
    contextSpaceId?: string | null;
    conversationId?: string | null;
    botId?: string | null;
    callerMode?: MemoryCallerMode;
    allowCrossSpace?: boolean;
    includeArchived?: boolean;
    targetSpaceIds?: readonly string[];
    disclosedMemoryIds?: readonly string[];
    disclosedCompartmentIds?: readonly string[];
    validAtMs?: number;
    asOfRecordedMs?: number;
    targetRef?: string | null;
    timeZone?: string | null;
  },
): { ok: true; ctx: MemoryAccessContext; effectiveBotDisclosure?: BotDisclosurePolicy | null } | { ok: false; status: 400 | 403 | 404 | 410; error: string } {
  let normalizedTargetRef: string | undefined;
  if (params.targetRef !== undefined && params.targetRef !== null) {
    const cleanTarget = normalizeMemoryTargetRef(params.targetRef);
    if (!cleanTarget) {
      return { ok: false, status: 400, error: "InvalidTargetRef: expected single-line 2..48 char identifier" };
    }
    normalizedTargetRef = cleanTarget;
  }
  let normalizedTimeZone: string | undefined;
  if (params.timeZone !== undefined && params.timeZone !== null) {
    const cleanTz = normalizeIanaTimeZone(params.timeZone);
    if (!cleanTz) {
      return { ok: false, status: 400, error: "InvalidTimeZone: expected valid IANA timeZone identifier" };
    }
    normalizedTimeZone = cleanTz;
  }
  if (params.disclosedCompartmentIds?.some((cmp) => isReservedCompartmentId(cmp))) {
    return { ok: false, status: 403, error: "ReservedCompartmentId: isolated/system compartments cannot be disclosed" };
  }
  const unrestricted = isUnrestrictedHuman(auth);
  const hasPrivilegedFlag = Boolean(
    params.allowCrossSpace ||
      params.callerMode === "silan_brain" ||
      (params.disclosedMemoryIds && params.disclosedMemoryIds.length > 0) ||
      (params.disclosedCompartmentIds && params.disclosedCompartmentIds.length > 0),
  );
  if (hasPrivilegedFlag && !unrestricted) {
    return {
      ok: false,
      status: 403,
      error: "CrossSpaceAccessDenied: privileged memory governance requires unrestricted human authority",
    };
  }
  if (params.callerMode === "bot" && !params.botId) {
    return { ok: false, status: 400, error: "BotIdRequired: callerMode 'bot' requires a botId" };
  }

  const normalizedSpaceId =
    unrestricted &&
    params.spaceId === PERSONAL_CHAT_SPACE_ALIAS &&
    deps.store.getSpace(PERSONAL_CHAT_SPACE_ALIAS) === undefined
      ? PERSONAL_INBOX_SPACE_ID
      : params.spaceId;
  const scopeCheck = resolveAuthorizedSpaceId(auth, normalizedSpaceId);
  if (!scopeCheck.ok) return scopeCheck;

  let resolvedSpace: Space | null = null;
  if (scopeCheck.spaceId) {
    const space = deps.store.getSpace(scopeCheck.spaceId) ?? null;
    resolvedSpace = space;
    if (space && isSpaceCompartmentShredded(deps, space)) {
      return {
        ok: false,
        status: 410,
        error: `CompartmentShredded: space '${space.id}' was crypto-shredded`,
      };
    }
    if (!space && scopeCheck.spaceId === PERSONAL_INBOX_SPACE_ID && isCompartmentShreddedAnywhere(deps, PERSONAL_INBOX_COMPARTMENT_ID)) {
      return {
        ok: false,
        status: 410,
        error: `CompartmentShredded: compartment '${PERSONAL_INBOX_COMPARTMENT_ID}' was crypto-shredded`,
      };
    }
  }

  let shareOwnPrivateInSpaces = true;
  let effectiveBotDisclosure: BotDisclosurePolicy | null = null;
  if (params.botId) {
    const bot = deps.store.bots.getBot(params.botId);
    if (!unrestricted) {
      if (!scopeCheck.spaceId) {
        return { ok: false, status: 403, error: "BotAccessDenied: bot memory access requires a mounted space" };
      }
      const mounted = deps.store.bots
        .listSpaceBots(scopeCheck.spaceId)
        .find((sb) => sb.botId === params.botId && sb.status === "active");
      if (!mounted || !bot || isBotCompartmentShredded(deps, bot) || bot.lifecycleState === "archived") {
        return { ok: false, status: 403, error: "BotAccessDenied: bot is not actively mounted in authorized space" };
      }
      effectiveBotDisclosure = attenuateBotDisclosurePolicy(bot.disclosurePolicy, mounted.disclosureOverride);
      shareOwnPrivateInSpaces = effectiveBotDisclosure.shareOwnPrivateInSpaces;
    } else if (bot) {
      if (isBotCompartmentShredded(deps, bot)) {
        return { ok: false, status: 410, error: `CompartmentShredded: bot '${bot.id}' was crypto-shredded` };
      }
      const mounted = scopeCheck.spaceId
        ? deps.store.bots.listSpaceBots(scopeCheck.spaceId).find((sb) => sb.botId === bot.id)
        : undefined;
      effectiveBotDisclosure = attenuateBotDisclosurePolicy(bot.disclosurePolicy, mounted?.disclosureOverride);
      shareOwnPrivateInSpaces = effectiveBotDisclosure.shareOwnPrivateInSpaces;
    } else if (params.callerMode === "bot") {
      return { ok: false, status: 404, error: `BotNotFound: '${params.botId}'` };
    }
  }

  const explicitGrantCount =
    (unrestricted ? (params.disclosedMemoryIds?.length ?? 0) : 0) +
    (unrestricted ? (params.disclosedCompartmentIds?.length ?? 0) : 0);
  if (params.callerMode === "bot" && params.botId && effectiveBotDisclosure && explicitGrantCount > 0) {
    try {
      deps.kernel.chargeSourceDisclosure(
        `bot_disclosure:${params.botId}:${scopeCheck.spaceId ?? "direct"}`,
        explicitGrantCount * 64,
        effectiveBotDisclosure.maxDisclosureBits,
      );
    } catch (err) {
      return { ok: false, status: 403, error: err instanceof Error ? err.message : "DisclosureBudgetExceeded" };
    }
  }

  const exclusions = collectLiveMemoryExclusions(deps, { callerMode: params.callerMode });
  const globalChatGrants = applyPersonalGlobalChatMemoryPolicy({
    deps,
    unrestricted,
    isBotCaller: Boolean(params.botId || params.callerMode === "bot"),
    space: resolvedSpace,
    spaceId: scopeCheck.spaceId,
    contextSpaceId: params.contextSpaceId,
    baseExcludedCompartmentIds: exclusions.excludedCompartmentIds,
    baseDisclosedCompartmentIds: params.disclosedCompartmentIds,
  });
  const ctx: MemoryAccessContext = enforceSharedSpacePolicy(deps, {
    actorId: deriveActorId(auth),
    spaceId: scopeCheck.spaceId,
    conversationId: params.conversationId ?? null,
    botId: params.botId ?? null,
    callerMode: params.callerMode,
    allowCrossSpace: Boolean(
      params.allowCrossSpace &&
        unrestricted &&
        (params.callerMode !== "bot" || effectiveBotDisclosure?.allowCrossSpaceRecall === true),
    ),
    includeArchived: Boolean(params.includeArchived),
    targetSpaceIds: params.targetSpaceIds,
    shareOwnPrivateInSpaces,
    excludedCompartmentIds: globalChatGrants.excludedCompartmentIds,
    excludedBotIds: exclusions.excludedBotIds,
    grantedMemoryIds: unrestricted ? params.disclosedMemoryIds : undefined,
    grantedCompartmentIds: globalChatGrants.grantedCompartmentIds,
    validAtMs: params.validAtMs,
    asOfRecordedMs: params.asOfRecordedMs,
    ...(normalizedTargetRef !== undefined ? { targetRef: normalizedTargetRef } : {}),
    ...(normalizedTimeZone !== undefined ? { timeZone: normalizedTimeZone } : {}),
  });
  return { ok: true, ctx, effectiveBotDisclosure };
}

/**
 * Resolves Space turn speaker (`silan` Brain vs. `@Bot` / explicit `targetBotId`),
 * enforces strict non-escalation for non-unrestricted callers, performs zero-friction `@Bot`
 * auto-attachment only for unrestricted humans, and builds the disclosure-governed `MemoryAccessContext`.
 */
export function prepareSpaceTurnSpeaker(
  deps: PrepareSpeakerDeps,
  params: {
    space: Space;
    contextSpace?: Space | null;
    contextSpaceId?: string | null;
    prompt: string;
    conversationId: string;
    actorId: string;
    auth: DaemonAuthContext;
    authorityEpoch: number;
    targetBotId?: string;
    requestedProvider?: string;
    requestedModelId?: string;
    allowCrossSpace?: boolean;
    includeArchived?: boolean;
    disclosedMemoryIds?: readonly string[];
    disclosedCompartmentIds?: readonly string[];
    validAtMs?: number;
    targetRef?: string;
    timeZone?: string;
  },
): { ok: true; prepared: PreparedSpaceTurnSpeaker } | { ok: false; error: string; status: 400 | 403 | 404 | 409 | 410 } {
  let normalizedTargetRef: string | undefined;
  if (params.targetRef !== undefined) {
    const cleanTarget = normalizeMemoryTargetRef(params.targetRef);
    if (!cleanTarget) {
      return { ok: false, status: 400, error: "InvalidTargetRef: expected single-line 2..48 char identifier" };
    }
    normalizedTargetRef = cleanTarget;
  }
  let normalizedTimeZone: string | undefined;
  if (params.timeZone !== undefined) {
    const cleanTz = normalizeIanaTimeZone(params.timeZone);
    if (!cleanTz) {
      return { ok: false, status: 400, error: "InvalidTimeZone: expected valid IANA timeZone identifier" };
    }
    normalizedTimeZone = cleanTz;
  }
  if (params.disclosedCompartmentIds?.some((cmp) => isReservedCompartmentId(cmp))) {
    return { ok: false, status: 403, error: "ReservedCompartmentId: isolated/system compartments cannot be disclosed" };
  }
  const unrestricted = isUnrestrictedHuman(params.auth);
  if (
    (params.allowCrossSpace ||
      (params.disclosedMemoryIds && params.disclosedMemoryIds.length > 0) ||
      (params.disclosedCompartmentIds && params.disclosedCompartmentIds.length > 0)) &&
    !unrestricted
  ) {
    return {
      ok: false,
      status: 403,
      error: "CrossSpaceDisclosureDenied: explicit cross-space/compartment disclosure requires unrestricted human authority",
    };
  }

  const isShared = params.space.spaceKind === "shared";
  if (isShared && params.targetBotId !== undefined) {
    return { ok: false, status: 403, error: "SharedSpacePersonalBotBlocked: personal bots cannot be invoked inside a Shared Space" };
  }
  const mountedSpaceBots = isShared ? [] : deps.store.bots.listSpaceBots(params.space.id);
  const mountedIds = new Set(mountedSpaceBots.map((sb) => sb.botId));

  // Enforce verified principal-to-speaker binding for non-human callers (`RT3-B2`):
  // - A real `bot:<botId>` principal is pinned to its own mounted Bot (never escalates to silan:brain or sibling Bots).
  // - Generic non-human principals (`agent:*`, spoofed `silan:brain` with `isHuman: false`) cannot target or @mention mounted Bots.
  let effectiveExplicitBotId = params.targetBotId;
  if (!params.auth.isHuman) {
    const verifiedPrincipal = params.auth.principal?.trim() || "unknown";
    const claimedBotId = verifiedPrincipal.startsWith("bot:") ? verifiedPrincipal.slice(4).trim() : null;
    const ownBot = claimedBotId ? (deps.store.bots.getBot(claimedBotId) ?? null) : null;
    if (ownBot) {
      if (isBotCompartmentShredded(deps, ownBot)) {
        return { ok: false, status: 410, error: `CompartmentShredded: bot '${ownBot.id}' was crypto-shredded` };
      }
      if (ownBot.lifecycleState === "archived") {
        return { ok: false, status: 403, error: `BotAccessDenied: bot '${ownBot.id}' is archived` };
      }
      if (params.targetBotId !== undefined && params.targetBotId !== ownBot.id) {
        return {
          ok: false,
          status: 403,
          error: `SovereignGateDenied: bot principal '${ownBot.id}' cannot impersonate bot '${params.targetBotId}'`,
        };
      }
      const ownMount = mountedSpaceBots.find((sb) => sb.botId === ownBot.id && sb.status === "active");
      if (!ownMount) {
        return { ok: false, status: 403, error: "BotAccessDenied: bot is not actively mounted in this space" };
      }
      effectiveExplicitBotId = ownBot.id;
    } else if (params.targetBotId !== undefined) {
      return {
        ok: false,
        status: 403,
        error: "SovereignGateDenied: non-human callers cannot impersonate mounted bots",
      };
    }
  }

  // If explicit targetBotId is given for a shredded Bot, fail closed 410 (for unrestricted) or 403 (for scoped).
  if (effectiveExplicitBotId) {
    const rawBot = deps.store.bots.getBot(effectiveExplicitBotId);
    if (!unrestricted && (!rawBot || !mountedIds.has(rawBot.id))) {
      return { ok: false, status: 403, error: "BotAccessDenied: bot is not mounted in this space" };
    }
    if (rawBot && isBotCompartmentShredded(deps, rawBot)) {
      return { ok: false, status: 410, error: `CompartmentShredded: bot '${rawBot.id}' was crypto-shredded` };
    }
  }

  // Non-unrestricted callers can ONLY invoke already-mounted active non-shredded SpaceBots; Shared Spaces block personal Bots completely.
  const candidateBots = isShared
    ? []
    : deps.store.bots
        .listBots({ includeArchived: true })
        .filter((b) => !isBotCompartmentShredded(deps, b))
        .filter((b) => (unrestricted ? true : mountedIds.has(b.id)));

  if (!params.auth.isHuman) {
    const mentionProbe = resolveTurnSpeaker({
      message: params.prompt,
      allBots: candidateBots,
      mountedSpaceBots,
    });
    if (
      mentionProbe.ok &&
      mentionProbe.resolved.kind === "bot" &&
      mentionProbe.resolved.bot.id !== effectiveExplicitBotId
    ) {
      return {
        ok: false,
        status: 403,
        error: "SovereignGateDenied: non-human callers cannot invoke another mounted bot via mention",
      };
    }
  }

  const resolvedRes = resolveTurnSpeaker({
    message: params.prompt,
    explicitBotId: effectiveExplicitBotId,
    allBots: candidateBots,
    mountedSpaceBots,
  });
  if (!resolvedRes.ok) return resolvedRes;

  const resolved = resolvedRes.resolved;
  if (resolved.kind === "silan") {
    const provider = params.requestedProvider ?? deps.defaultModel?.provider;
    const modelId = params.requestedModelId ?? deps.defaultModel?.modelId;
    const exclusions = collectLiveMemoryExclusions(deps, {
      callerMode: unrestricted ? "silan_brain" : undefined,
    });
    const globalChatGrants = applyPersonalGlobalChatMemoryPolicy({
      deps,
      unrestricted,
      isBotCaller: false,
      space: params.space,
      spaceId: params.space.id,
      contextSpace: params.contextSpace,
      contextSpaceId: params.contextSpaceId,
      baseExcludedCompartmentIds: exclusions.excludedCompartmentIds,
      baseDisclosedCompartmentIds: !isShared && unrestricted ? params.disclosedCompartmentIds : undefined,
    });
    const memoryCtx: MemoryAccessContext = enforceSharedSpacePolicy(deps, {
      actorId: params.actorId,
      spaceId: params.space.id,
      conversationId: params.conversationId,
      botId: null,
      // Only unrestricted human authority invokes All-Knowing Silan Brain across Bot compartments (disabled in Shared Spaces).
      callerMode: !isShared && unrestricted ? "silan_brain" : undefined,
      includeAllBots: !isShared && unrestricted,
      allowCrossSpace: Boolean(!isShared && params.allowCrossSpace && unrestricted),
      includeArchived: Boolean(params.includeArchived),
      excludedCompartmentIds: globalChatGrants.excludedCompartmentIds,
      excludedBotIds: exclusions.excludedBotIds,
      grantedMemoryIds: !isShared && unrestricted ? params.disclosedMemoryIds : undefined,
      grantedCompartmentIds: !isShared && unrestricted ? globalChatGrants.grantedCompartmentIds : undefined,
      strictCompartmentId: getSharedSpaceStrictCompartment(deps, params.space.id),
      ...(params.validAtMs !== undefined ? { validAtMs: params.validAtMs } : {}),
      ...(normalizedTargetRef !== undefined ? { targetRef: normalizedTargetRef } : {}),
      ...(normalizedTimeZone !== undefined ? { timeZone: normalizedTimeZone } : {}),
    });
    return {
      ok: true,
      prepared: {
        kind: "silan",
        bot: null,
        spaceBot: null,
        autoAttached: false,
        mentions: resolved.mentions,
        speaker: buildSpeakerAttribution({ provider, model: modelId }),
        memoryCtx,
        botFraming: null,
        effectiveProvider: provider,
        effectiveModelId: modelId,
        effectiveDisclosure: null,
      },
    };
  }

  let spaceBot = resolved.spaceBot;
  if (resolved.needsAutoAttach && !unrestricted) {
    return {
      ok: false,
      status: 403,
      error: "SovereignGateDenied: auto-attaching global bots requires unrestricted human authority",
    };
  }

  const effectiveDisclosure = attenuateBotDisclosurePolicy(
    resolved.bot.disclosurePolicy,
    spaceBot?.disclosureOverride,
  );
  const grantedMemoryIds = unrestricted ? params.disclosedMemoryIds : undefined;
  const grantedCompartmentIds = unrestricted ? params.disclosedCompartmentIds : undefined;

  // Charge UN-CLAMPED Ring-0 disclosure budget BEFORE mutating space_bots on auto-attach!
  const explicitGrantCount = (grantedMemoryIds?.length ?? 0) + (grantedCompartmentIds?.length ?? 0);
  if (explicitGrantCount > 0) {
    try {
      deps.kernel.chargeSourceDisclosure(
        `bot_disclosure:${resolved.bot.id}:${params.space.id}`,
        explicitGrantCount * 64,
        effectiveDisclosure.maxDisclosureBits,
      );
    } catch (err) {
      return {
        ok: false,
        status: 403,
        error: err instanceof Error ? err.message : "DisclosureBudgetExceeded",
      };
    }
  }

  let autoAttached = false;
  if (resolved.needsAutoAttach) {
    spaceBot = deps.store.bots.attachBotToSpace(
      params.space.id,
      { botId: resolved.bot.id, status: "active", autoAttached: true },
      params.authorityEpoch,
    );
    autoAttached = true;
  }

  const provider =
    params.requestedProvider ?? spaceBot?.providerOverride ?? resolved.bot.defaultProvider ?? deps.defaultModel?.provider;
  const modelId =
    params.requestedModelId ?? spaceBot?.modelOverride ?? resolved.bot.defaultModel ?? deps.defaultModel?.modelId;
  const allowBotCrossSpace = Boolean(
    effectiveDisclosure.allowCrossSpaceRecall && params.allowCrossSpace && unrestricted,
  );

  const botExclusions = collectLiveMemoryExclusions(deps, { callerMode: "bot" });
  const memoryCtx: MemoryAccessContext = {
    actorId: params.actorId,
    spaceId: params.space.id,
    conversationId: params.conversationId,
    botId: resolved.bot.id,
    callerMode: "bot",
    includeAllBots: false,
    shareOwnPrivateInSpaces: effectiveDisclosure.shareOwnPrivateInSpaces,
    allowCrossSpace: allowBotCrossSpace,
    includeArchived: Boolean(params.includeArchived),
    excludedCompartmentIds: botExclusions.excludedCompartmentIds,
    excludedBotIds: botExclusions.excludedBotIds,
    grantedMemoryIds,
    grantedCompartmentIds,
    ...(params.validAtMs !== undefined ? { validAtMs: params.validAtMs } : {}),
    ...(normalizedTargetRef !== undefined ? { targetRef: normalizedTargetRef } : {}),
    ...(normalizedTimeZone !== undefined ? { timeZone: normalizedTimeZone } : {}),
  };

  const outRedactor =
    params.auth.isHuman && params.space.spaceKind !== "shared"
      ? deps.getRedactorForAuth(params.auth)
      : deps.getRedactorForSpace(params.space.id);
  const outScanner = getCallerSpaceScanner(deps, params.auth, params.space);
  const safeSpaceName = scrubSecretPatterns(
    scrubSecretPatterns(outRedactor.size() > 0 ? outRedactor.redactText(params.space.name) : params.space.name, outScanner),
  );

  return {
    ok: true,
    prepared: {
      kind: "bot",
      bot: resolved.bot,
      spaceBot,
      autoAttached,
      matchedMention: resolved.matchedMention,
      mentions: resolved.mentions,
      speaker: buildSpeakerAttribution({ bot: resolved.bot, spaceBot, provider, model: modelId }),
      memoryCtx,
      botFraming: buildBotSystemFraming({ bot: resolved.bot, spaceBot, spaceName: safeSpaceName }),
      effectiveProvider: provider,
      effectiveModelId: modelId,
      effectiveDisclosure,
    },
  };
}

/** Filters turn tools against Bot toolWhitelist and attenuated capCeiling/capPreset allowFileWrite. */
export function filterToolsForBot<T extends { name: string; requiresFileWrite?: boolean }>(
  baseTools: readonly T[],
  bot: Bot,
  spaceBot?: SpaceBot | null,
): T[] {
  const allowWrite = spaceBot ? spaceBot.capCeiling.allowFileWrite : bot.capPreset.allowFileWrite;
  let out = allowWrite ? [...baseTools] : baseTools.filter((t) => !t.requiresFileWrite);
  if (bot.toolWhitelist.length > 0) {
    const wl = new Set(bot.toolWhitelist);
    out = out.filter((t) => wl.has(t.name));
  }
  return out;
}

/** Filters Space turn tools against Bot toolWhitelist and attenuated capCeiling.allowFileWrite. */
export function filterToolsForPreparedSpeaker<T extends { name: string; requiresFileWrite?: boolean }>(
  baseTools: readonly T[],
  prepared: PreparedSpaceTurnSpeaker,
): T[] {
  if (prepared.kind !== "bot" || !prepared.bot) return [...baseTools];
  return filterToolsForBot(baseTools, prepared.bot, prepared.spaceBot);
}

/** Collects all compartment IDs referenced by explicit disclosure grants AND implicitly assembled L0/L1 context. */
export function collectDisclosedCompartmentIds(
  deps: DisclosedCompartmentDeps,
  disclosedCompartmentIds?: readonly string[],
  disclosedMemoryIds?: readonly string[],
  l0Entries?: readonly { compartmentId: string }[],
  l1Items?: readonly { id: string }[],
): string[] {
  const cmps = new Set<string>(disclosedCompartmentIds ?? []);
  for (const e of l0Entries ?? []) cmps.add(e.compartmentId);
  const idsToLookup = new Set<string>(disclosedMemoryIds ?? []);
  for (const item of l1Items ?? []) idsToLookup.add(item.id);
  if (idsToLookup.size > 0) {
    const cogQueries = resolveCognitionQueries(deps);
    for (const mid of idsToLookup) {
      const meta = cogQueries.getMemoryLifecycleTargetMeta(mid);
      if (meta) cmps.add(meta.compartmentId);
    }
  }
  return [...cmps];
}

export function createLinkedTurnAbort(parentSignal?: AbortSignal): { controller: AbortController; cleanup: () => void } {
  const controller = new AbortController();
  if (!parentSignal) return { controller, cleanup: () => {} };
  if (parentSignal.aborted) {
    controller.abort(parentSignal.reason);
    return { controller, cleanup: () => {} };
  }
  const onAbort = () => controller.abort(parentSignal.reason);
  parentSignal.addEventListener("abort", onAbort, { once: true });
  return { controller, cleanup: () => parentSignal.removeEventListener("abort", onAbort) };
}

export { createGuardedTurnSseResponse } from "./single-turn-fallback.ts";
