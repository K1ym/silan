import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  IdSchema,
  NonNegativeEpochMsSchema,
  SpaceIdSchema,
  attenuateBotCapPreset,
  isSafeMountDisplayName,
  isSafeMountRelativePath,
  isSafeSpaceApiPath,
  type Bot,
  type Space,
} from "../../../../packages/contracts/src/index.ts";
import { capAllows, type CapToken } from "../../../../packages/kernel/src/index.ts";
import type { MemoryAccessContext } from "../../../../packages/memory/src/index.ts";
import { PathGuard } from "../../../../packages/ports/src/fs/index.ts";
import { scrubSecretPatterns, type OutputRedactor } from "../../../../packages/secrets/src/index.ts";
import {
  deriveActorId,
  isReservedCompartmentId,
  isUnrestrictedHuman,
  resolveAuthorizedSpaceId,
} from "../routes/helpers.ts";
import { isBotCompartmentShredded, isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { getSharedSpaceStrictCompartment } from "../security/shared-space-policy.ts";
import { buildCompartmentShredded410Body } from "../stores/cursor-monotonic.ts";
import type {
  AuthSecurityDeps,
  CognitionRuntimeDeps,
  DaemonAuthContext,
  RouteMemoryWikiDeps,
  RouteNotesDeps,
  RouteStorageCoreDeps,
  S2Deps,
  SpaceConversationDeps,
} from "../types.ts";

export type SpaceActivityDeps = Pick<RouteStorageCoreDeps, "dataDir" | "kernel" | "store" | "envelopeStore"> &
  Partial<Pick<RouteStorageCoreDeps, "nowMs">> &
  Pick<AuthSecurityDeps, "kekManager"> &
  Partial<Pick<AuthSecurityDeps, "redactor" | "getRedactorForAuth" | "getRedactorForSpace">> &
  Pick<RouteMemoryWikiDeps, "memoryStore"> &
  Partial<Pick<RouteMemoryWikiDeps, "cognitionQueries" | "commitmentStore" | "marginNoteStore" | "synthesisStore">> &
  Partial<Pick<RouteNotesDeps, "noteStore">> &
  Partial<Pick<CognitionRuntimeDeps, "planStore" | "playbookStore" | "trustCellStore" | "workspaceGrantStore">> &
  Partial<Pick<SpaceConversationDeps, "sharedSpaces">> &
  Partial<Pick<S2Deps, "authorizationMode" | "enableDetachedRuns">>;

export const SPACE_ACTIVITY_ACTOR_KINDS = ["human", "assistant", "system", "unknown"] as const;
export const SpaceActivityActorKindSchema = z.enum(SPACE_ACTIVITY_ACTOR_KINDS);
export type SpaceActivityActorKind = z.infer<typeof SpaceActivityActorKindSchema>;

export const SPACE_ACTIVITY_OUTCOMES = [
  "committed", "pending_approval", "approved_unverified", "in_progress", "proposed",
  "rejected", "cancelled", "rolled_back", "undone", "undone_with_conflict",
  "stopped", "revoked", "stale_or_revoked", "interrupted", "partial_or_incomplete",
  "failed", "outcome_unknown", "reconciled", "archived", "deleted", "recorded",
] as const;
export const SpaceActivityOutcomeSchema = z.enum(SPACE_ACTIVITY_OUTCOMES);
export type SpaceActivityOutcome = z.infer<typeof SpaceActivityOutcomeSchema>;

export const SPACE_ACTIVITY_CATEGORIES = [
  "note", "canvas", "file_effect", "coedit_batch", "approval", "run", "authority",
  "decision", "commitment", "annotation", "memory", "plan_playbook",
  "collaboration", "connector", "compute_node", "space",
] as const;
export const SpaceActivityCategorySchema = z.enum(SPACE_ACTIVITY_CATEGORIES);
export type SpaceActivityCategory = z.infer<typeof SpaceActivityCategorySchema>;

export const SpaceActivityLinkedAnnotationSchema = z.object({
  kind: z.enum([
    "margin_note", "note_block_ref", "canvas_ref", "commitment_ref",
    "deliberation_ref", "mandate_ref", "memory_ref", "recorded_reason",
  ]),
  id: z.string().min(1).max(160),
  label: z.string().max(240).nullable(),
  status: z.string().max(64).nullable(),
  actorKind: SpaceActivityActorKindSchema,
  actorId: z.string().max(160).nullable(),
  revision: z.number().int().min(1).nullable(),
  sourceRef: z.string().max(240).nullable(),
  updatedAtMs: NonNegativeEpochMsSchema,
  openEndpoint: z.string().max(512).nullable(),
}).strict();
export type SpaceActivityLinkedAnnotation = z.infer<typeof SpaceActivityLinkedAnnotationSchema>;

export const SpaceActivityEntrySchema = z.object({
  entryId: z.string().min(1).max(160),
  cursor: z.number().int().min(1).nullable(),
  occurredAtMs: NonNegativeEpochMsSchema,
  authorityEpoch: z.number().int().min(1),
  category: SpaceActivityCategorySchema,
  action: z.string().min(1).max(80),
  outcome: SpaceActivityOutcomeSchema,
  actor: z.object({
    kind: SpaceActivityActorKindSchema,
    actorId: z.string().max(160).nullable(),
    botId: IdSchema.nullable(),
    initiatedByActorId: z.string().max(160).nullable(),
    certainty: z.enum(["verified", "route_inferred", "unknown"]),
  }).strict(),
  target: z.object({
    kind: z.string().min(1).max(64),
    id: z.string().min(1).max(200),
    label: z.string().max(240).nullable(),
    observedVersion: z.string().max(128).nullable(),
    currentVersion: z.string().max(128).nullable(),
    currentState: z.string().max(64).nullable(),
    superseded: z.boolean(),
    openEndpoint: z.string().max(512).nullable(),
  }).strict(),
  runRef: z.object({
    runId: IdSchema.nullable(),
    batchId: IdSchema.nullable(),
    fiberId: IdSchema.nullable(),
    effectId: IdSchema.nullable(),
  }).strict(),
  evidence: z.object({
    sourceKind: z.enum(["daemon_event_verified", "persisted_record_only"]),
    verifiedStores: z.array(z.string().min(1).max(64)).min(1).max(8),
    evidenceRole: z.literal("episodic_operation_trace"),
    notLongTermPreference: z.literal(true),
  }).strict(),
  linkedAnnotations: z.array(SpaceActivityLinkedAnnotationSchema).max(6),
}).strict();
export type SpaceActivityEntry = z.infer<typeof SpaceActivityEntrySchema>;

export const SpaceActivityPendingApprovalSchema = z.object({
  kind: z.enum(["s2_fiber", "ring0_effect"]),
  id: IdSchema,
  actionKind: z.string().min(1).max(64),
  label: z.string().max(240).nullable(),
  outcome: z.enum(["pending_approval", "approved_unverified"]),
  actorKind: SpaceActivityActorKindSchema,
  actorId: z.string().max(160).nullable(),
  batchId: IdSchema.nullable(),
  effectId: IdSchema.nullable(),
  updatedAtMs: NonNegativeEpochMsSchema,
  openEndpoint: z.string().max(512).nullable(),
}).strict();
export type SpaceActivityPendingApproval = z.infer<typeof SpaceActivityPendingApprovalSchema>;

export const SpaceActivityActiveRunSchema = z.object({
  runId: IdSchema,
  runStatus: z.string().min(1).max(64),
  outcome: SpaceActivityOutcomeSchema,
  actorKind: SpaceActivityActorKindSchema,
  actorId: z.string().max(160).nullable(),
  suspendedFiberId: IdSchema.nullable(),
  replayForbidden: z.boolean(),
  unknownEffectCount: z.number().int().nonnegative(),
  touchedNoteCount: z.number().int().nonnegative(),
  startedAtMs: NonNegativeEpochMsSchema,
  endedAtMs: NonNegativeEpochMsSchema.nullable(),
}).strict();
export type SpaceActivityActiveRun = z.infer<typeof SpaceActivityActiveRunSchema>;

export const SpaceActivityCanvasSummarySchema = z.object({
  canvasId: IdSchema,
  title: z.string().max(240),
  canvasKind: z.string().min(1).max(64),
  revision: z.number().int().min(1),
  actorKind: SpaceActivityActorKindSchema,
  actorId: z.string().max(160).nullable(),
  nodeCount: z.number().int().nonnegative(),
  edgeCount: z.number().int().nonnegative(),
  savedAppRecordCount: z.number().int().nonnegative(),
  updatedAtMs: NonNegativeEpochMsSchema,
  openEndpoint: z.string().max(512).nullable(),
}).strict();
export type SpaceActivityCanvasSummary = z.infer<typeof SpaceActivityCanvasSummarySchema>;

export const SpaceActivityUnverifiedEffectSchema = z.object({
  effectId: IdSchema,
  ring0State: z.enum(["Authorized", "Dispatched", "OutcomeUnknown"]),
  outcome: z.enum(["approved_unverified", "outcome_unknown"]),
  sinkId: z.string().min(1).max(64),
  targetLabel: z.string().max(240).nullable(),
  batchId: IdSchema.nullable(),
  authorizeEpoch: z.number().int().nonnegative(),
}).strict();
export type SpaceActivityUnverifiedEffect = z.infer<typeof SpaceActivityUnverifiedEffectSchema>;

export const SpaceActivityViewSchema = z.object({
  viewVersion: z.literal(1),
  spaceId: SpaceIdSchema,
  spaceKind: z.enum(["personal", "shared"]),
  authorityEpoch: z.number().int().min(1),
  generatedAtMs: NonNegativeEpochMsSchema,
  viewer: z.object({
    actorKind: z.enum(["human", "assistant"]),
    actorId: z.string().min(1).max(160),
    botId: IdSchema.nullable(),
    scope: z.enum(["unrestricted_human", "space_scoped_human", "space_scoped_agent", "space_mounted_bot"]),
  }).strict(),
  cursor: z.object({
    requestedAfterCursor: z.number().int().nonnegative().nullable(),
    nextCursor: z.number().int().nonnegative(),
    latestCursor: z.number().int().nonnegative(),
    hasMore: z.boolean(),
    truncatedOlder: z.boolean(),
    status: z.enum(["ok", "cursor_ahead_of_latest"]),
    reconcileRequired: z.boolean(),
  }).strict(),
  semantics: z.object({
    reconstructibleView: z.literal(true),
    containsRawEventPayloads: z.literal(false),
    containsChatTranscripts: z.literal(false),
    containsFileBodies: z.literal(false),
    containsCredentials: z.literal(false),
    containsKeyboardTelemetry: z.literal(false),
    treatsActionsAsLongTermPreferences: z.literal(false),
  }).strict(),
  items: z.array(SpaceActivityEntrySchema),
  currentProgress: z.object({
    pendingApprovals: z.array(SpaceActivityPendingApprovalSchema),
    activeRuns: z.array(SpaceActivityActiveRunSchema),
    activeCanvases: z.array(SpaceActivityCanvasSummarySchema),
    unverifiedEffects: z.array(SpaceActivityUnverifiedEffectSchema),
  }).strict(),
  counts: z.object({
    returned: z.number().int().nonnegative(),
    pendingApprovals: z.number().int().nonnegative(),
    activeRuns: z.number().int().nonnegative(),
    unverifiedEffects: z.number().int().nonnegative(),
    linkedAnnotations: z.number().int().nonnegative(),
  }).strict(),
}).strict();
export type SpaceActivityView = z.infer<typeof SpaceActivityViewSchema>;

export interface BuildSpaceActivityOptions {
  readonly afterCursor?: number;
  readonly window?: "forward" | "latest";
  readonly limit?: number;
  readonly includeAnnotations?: boolean;
  readonly includeArchived?: boolean;
  readonly knownAuthorityEpoch?: number;
  readonly requestedBotId?: string;
  readonly explicitBot?: Bot | null;
  readonly compactForAgent?: boolean;
  readonly extraRedactor?: OutputRedactor;
  /** Live S2 step CapToken to enforce Ring-0 capability, compartment & epoch attenuation inside S2 tool calls. */
  readonly capToken?: CapToken;
  /** Already-attenuated S2 MemoryAccessContext; when `null`, memory projection is disabled fail-closed. */
  readonly preAttenuatedMemoryCtx?: MemoryAccessContext | null;
  /** Live S2 run-basis verifier callback; failure denies activity projection fail-closed. */
  readonly validateRunBasis?: () => { ok: true } | { ok: false; reason: string };
}

export type SpaceActivityErrorResult = {
  readonly ok: false;
  readonly status: 400 | 403 | 404 | 409 | 410;
  readonly body: Record<string, unknown>;
};

export interface VerifiedSpaceActivityAccess {
  readonly ok: true;
  readonly liveSpace: Space;
  readonly viewer: SpaceActivityView["viewer"];
  readonly effectiveBot: Bot | null;
  readonly strictCompartmentId: string | null;
  readonly isHumanViewer: boolean;
}

/**
 * Live visibility and authorization gate for Space Activity reads.
 * Re-verifies space liveness, shred / ShredPending, Shared Space share withdrawal,
 * archive state, mounted bot liveness/ReadPlain preset, S2 run basis, and Ring-0 CapToken.
 */
export function resolveSpaceActivityAccess(
  deps: SpaceActivityDeps,
  auth: DaemonAuthContext,
  requestedSpace: Space,
  opts: BuildSpaceActivityOptions,
): VerifiedSpaceActivityAccess | SpaceActivityErrorResult {
  const scope = resolveAuthorizedSpaceId(auth, requestedSpace.id);
  if (!scope.ok) return { ok: false, status: scope.status, body: { error: scope.error } };

  const liveSpace = deps.store.getSpace(requestedSpace.id);
  if (!liveSpace) return { ok: false, status: 404, body: { error: "SpaceNotFound" } };
  if (isReservedCompartmentId(liveSpace.compartmentId)) {
    return { ok: false, status: 403, body: { error: "ReservedCompartmentId" } };
  }
  if (isSpaceCompartmentShredded(deps, liveSpace)) {
    return {
      ok: false,
      status: 410,
      body: buildCompartmentShredded410Body({
        compartmentId: liveSpace.compartmentId,
        shreddedSpaceId: liveSpace.id,
        snapshotCursor: deps.store.getLatestCursor(),
      }) as Record<string, unknown>,
    };
  }
  if (liveSpace.spaceKind === "shared" && deps.sharedSpaces?.getSharedSpace(liveSpace.id)?.status === "tombstoned") {
    return {
      ok: false,
      status: 409,
      body: {
        error: `ShareWithdrawn: incremental sync and shared access are blocked for '${liveSpace.id}' after share withdrawal`,
        code: "share_withdrawn",
        shareWithdrawn: true,
        incrementalSyncBlocked: true,
        previouslyDisclosedCannotBeRecalled: true,
      },
    };
  }
  if (liveSpace.lifecycleState === "archived" || liveSpace.status === "dropped") {
    return { ok: false, status: 409, body: { error: `SpaceArchived: wake space '${liveSpace.id}' first`, code: "space_archived" } };
  }
  if (opts.includeArchived === true && auth.isHuman !== true) {
    return { ok: false, status: 403, body: { error: "SovereignGateDenied: includeArchived requires human authority" } };
  }
  if (opts.validateRunBasis) {
    const basis = opts.validateRunBasis();
    if (!basis.ok) return { ok: false, status: 403, body: { error: `StaleRunBasis: ${basis.reason}` } };
  }

  const verifyBot = (botId: string, missingIs404: boolean): { ok: true; bot: Bot } | SpaceActivityErrorResult => {
    if (liveSpace.spaceKind === "shared") {
      return { ok: false, status: 403, body: { error: "SharedSpacePersonalBotBlocked: personal bots cannot access a Shared Space" } };
    }
    const bot = deps.store.bots.getBot(botId);
    if (!bot) {
      return { ok: false, status: missingIs404 ? 404 : 403, body: { error: missingIs404 ? `BotNotFound: '${botId}'` : "BotAccessDenied" } };
    }
    if (isBotCompartmentShredded(deps, bot)) {
      return {
        ok: false,
        status: 410,
        body: buildCompartmentShredded410Body({
          compartmentId: bot.compartmentId,
          shreddedBotId: bot.id,
          snapshotCursor: deps.store.getLatestCursor(),
        }) as Record<string, unknown>,
      };
    }
    if (bot.lifecycleState === "archived") {
      return { ok: false, status: 403, body: { error: `BotAccessDenied: bot '${bot.id}' is archived` } };
    }
    const mount = deps.store.bots.listSpaceBots(liveSpace.id).find((sb) => sb.botId === bot.id && sb.status === "active");
    if (!mount) {
      return { ok: false, status: 403, body: { error: `BotNotActiveInSpace: bot '${bot.id}' is not actively mounted` } };
    }
    if (!attenuateBotCapPreset(bot.capPreset, mount.capCeiling).allowedRights.includes("ReadPlain")) {
      return { ok: false, status: 403, body: { error: `CapCeilingDenied: bot '${bot.id}' lacks ReadPlain` } };
    }
    return { ok: true, bot };
  };

  let effectiveBot: Bot | null = null;
  const principal = (auth.principal ?? "unknown").trim();
  if (auth.isHuman !== true) {
    if (principal.startsWith("bot:")) {
      const claimed = principal.slice(4).trim();
      if (!claimed) return { ok: false, status: 403, body: { error: "BotAccessDenied: malformed bot principal" } };
      if ((opts.requestedBotId && opts.requestedBotId !== claimed) || (opts.explicitBot && opts.explicitBot.id !== claimed)) {
        return { ok: false, status: 403, body: { error: "SovereignGateDenied: bot principal mismatch" } };
      }
      const checked = verifyBot(claimed, false);
      if (!checked.ok) return checked;
      effectiveBot = checked.bot;
    } else if (opts.requestedBotId) {
      return { ok: false, status: 403, body: { error: "SovereignGateDenied: non-human callers cannot impersonate mounted bots" } };
    } else if (opts.explicitBot) {
      const checked = verifyBot(opts.explicitBot.id, false);
      if (!checked.ok) return checked;
      effectiveBot = checked.bot;
    }
  } else {
    const targetBotId = opts.requestedBotId ?? opts.explicitBot?.id;
    if (targetBotId) {
      const checked = verifyBot(targetBotId, opts.requestedBotId !== undefined);
      if (!checked.ok) return checked;
      effectiveBot = checked.bot;
    }
  }

  if (opts.capToken) {
    const allowed = capAllows(
      opts.capToken,
      { right: "ReadPlain", target: `space:${liveSpace.id}`, purpose: "*", worldScope: "real" },
      deps.kernel.clock.bootNowMs(),
      deps.kernel.getAuthorityEpoch(),
    );
    const subjectMismatch = effectiveBot !== null && opts.capToken.subject !== `bot:${effectiveBot.id}`;
    if (!allowed || opts.capToken.compartment !== liveSpace.compartmentId || subjectMismatch) {
      return { ok: false, status: 403, body: { error: "CapCeilingDenied: token lacks live ReadPlain for space" } };
    }
  }

  const isHumanViewer = auth.isHuman === true && effectiveBot === null;
  const unrestricted = isUnrestrictedHuman(auth) && effectiveBot === null;
  return {
    ok: true,
    liveSpace,
    viewer: {
      actorKind: isHumanViewer ? "human" : "assistant",
      actorId: effectiveBot ? `bot:${effectiveBot.id}` : deriveActorId(auth),
      botId: effectiveBot?.id ?? null,
      scope: effectiveBot
        ? "space_mounted_bot"
        : unrestricted
          ? "unrestricted_human"
          : isHumanViewer
            ? "space_scoped_human"
            : "space_scoped_agent",
    },
    effectiveBot,
    strictCompartmentId: getSharedSpaceStrictCompartment(deps, liveSpace.id),
    isHumanViewer,
  };
}

export function safeBasename(raw: string): string | null {
  const cleaned = path.basename(raw).replace(/[\u0000-\u001f\u007f/\\]+/g, "_").replace(/^[A-Za-z]:/, "").trim().slice(0, 128);
  return isSafeMountDisplayName(cleaned) ? cleaned : null;
}

export interface SpaceActivitySanitizer {
  readonly redactText: (raw: string, maxLen?: number) => string;
  readonly toSafePathLabel: (rawPath: string | null | undefined) => string | null;
  readonly sanitizeSourceRef: (rawRef: string | null | undefined) => string | null;
  readonly safeSpaceEndpoint: (suffix: string) => string | null;
}

export function createSpaceActivitySanitizer(
  deps: SpaceActivityDeps,
  auth: DaemonAuthContext,
  space: Space,
  extraRedactor?: OutputRedactor,
): SpaceActivitySanitizer {
  const preimageDir = path.join(deps.kernel.dir, "preimages");
  const mountRoots: Array<{ canonicalRoot: string; rawRoot: string; name: string }> = [];
  const seen = new Set<string>();
  for (const rawMount of space.mountedFolders) {
    try {
      const guard = new PathGuard({
        mountedFolders: [rawMount],
        secretsDir: deps.kekManager.secretsDir,
        preimageDir,
        kernelDir: deps.kernel.dir,
      });
      const canonicalRoot = guard.getCanonicalMounts()[0];
      if (!canonicalRoot || seen.has(canonicalRoot)) continue;
      seen.add(canonicalRoot);
      mountRoots.push({ canonicalRoot, rawRoot: rawMount, name: safeBasename(canonicalRoot) ?? "root" });
    } catch {
      const resolvedRaw = path.resolve(rawMount);
      if (!seen.has(resolvedRaw)) {
        seen.add(resolvedRaw);
        mountRoots.push({ canonicalRoot: resolvedRaw, rawRoot: rawMount, name: safeBasename(resolvedRaw) ?? "root" });
      }
    }
  }
  mountRoots.sort((a, b) => b.canonicalRoot.length - a.canonicalRoot.length);

  const isShared = space.spaceKind === "shared";
  const spaceRed = typeof deps.getRedactorForSpace === "function" ? deps.getRedactorForSpace(space.id) : null;
  const authRed =
    isShared || typeof deps.getRedactorForAuth !== "function"
      ? null
      : deps.getRedactorForAuth({ ...auth, spaceId: space.id });
  const globalRed = isShared ? null : (deps.redactor ?? null);
  const extraRed = isShared ? null : (extraRedactor ?? null);

  const redactText = (raw: string, maxLen = 200): string => {
    let out = raw;
    for (const root of mountRoots) {
      for (const prefix of [root.canonicalRoot, root.rawRoot]) {
        if (!prefix || prefix.length < 2) continue;
        if (out.includes(`${prefix}${path.sep}`)) out = out.split(`${prefix}${path.sep}`).join(`${root.name}/`);
        if (out.includes(prefix)) out = out.split(prefix).join(root.name);
      }
    }
    out = out.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
    if (spaceRed && spaceRed.size() > 0) out = spaceRed.redactText(out);
    if (authRed && authRed !== spaceRed && authRed.size() > 0) out = authRed.redactText(out);
    if (extraRed && extraRed !== spaceRed && extraRed.size() > 0) out = extraRed.redactText(out, { anonymous: true });
    if (globalRed && globalRed !== spaceRed && globalRed.size() > 0) out = globalRed.redactText(out, { anonymous: true });
    out = scrubSecretPatterns(out);
    return out.length > maxLen ? `${out.slice(0, Math.max(1, maxLen - 1))}…` : out;
  };

  const toSafePathLabel = (rawPath: string | null | undefined): string | null => {
    if (!rawPath || typeof rawPath !== "string") return null;
    const trimmed = rawPath.trim();
    if (!trimmed) return null;
    const multiMount = mountRoots.length >= 2;
    let resolved = trimmed;
    if (path.isAbsolute(trimmed)) {
      try { resolved = fs.realpathSync(trimmed); } catch { resolved = path.resolve(trimmed); }
    }
    for (const root of mountRoots) {
      if (resolved === root.canonicalRoot || trimmed === root.rawRoot) return redactText(root.name, 160);
      if (resolved.startsWith(`${root.canonicalRoot}${path.sep}`)) {
        const rel = path.relative(root.canonicalRoot, resolved).split(path.sep).join("/");
        const prefixed = multiMount ? `${root.name}/${rel}` : rel;
        if (isSafeMountRelativePath(prefixed)) return redactText(prefixed, 200);
      }
    }
    const posix = trimmed.split("\\").join("/");
    if (!path.isAbsolute(trimmed) && isSafeMountRelativePath(posix)) return redactText(posix, 200);
    const base = safeBasename(trimmed);
    return base ? redactText(base, 160) : null;
  };

  const sanitizeSourceRef = (rawRef: string | null | undefined): string | null => {
    if (!rawRef || typeof rawRef !== "string") return null;
    const trimmed = rawRef.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith("file:")) {
      const rel = toSafePathLabel(trimmed.slice(5));
      return rel ? `file:${rel}` : null;
    }
    if (path.isAbsolute(trimmed) || /^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.startsWith("~/")) {
      const rel = toSafePathLabel(trimmed);
      return rel ? `file:${rel}` : null;
    }
    return redactText(trimmed, 200);
  };

  const encodedSpaceId = encodeURIComponent(space.id);
  const safeSpaceEndpoint = (suffix: string): string | null => {
    const candidate = `/api/spaces/${encodedSpaceId}${suffix}`;
    return isSafeSpaceApiPath(candidate) ? candidate : null;
  };

  return { redactText, toSafePathLabel, sanitizeSourceRef, safeSpaceEndpoint };
}

export function expandRefKeys(rawRef: string | null | undefined, sanitizer: SpaceActivitySanitizer): string[] {
  const safe = sanitizer.sanitizeSourceRef(rawRef);
  if (!safe) return [];
  const out = new Set<string>([safe]);
  const colonIdx = safe.indexOf(":");
  if (colonIdx > 0 && colonIdx < safe.length - 1) {
    const tail = safe.slice(colonIdx + 1);
    out.add(tail);
    if (safe.slice(0, colonIdx) === "file") {
      const base = safeBasename(tail);
      if (base) out.add(`file:${base}`);
    }
  } else if (safe.includes("/")) {
    const base = safeBasename(safe);
    if (base) out.add(`file:${base}`);
  }
  return [...out];
}
