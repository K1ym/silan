import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  S2_COEDIT_DEFAULT_PRESTATE_BUDGET_BYTES,
  computeShortLivedBatchCapTtlMs,
  recoverIncompleteBatchCoEdits,
  type S2BatchSagaBackend,
} from "../../../../packages/cognition/src/index.ts";
import {
  BatchCoEditManifestSchema,
  S2SuspendedFiberStateSchema,
  attenuateBotCapPreset,
  type BatchCoEditManifest,
  type Bot,
  type DaemonEventType,
  type S2AuthorizationMode,
  type Space,
} from "../../../../packages/contracts/src/index.ts";
import type { CapToken, Microkernel, Right } from "../../../../packages/kernel/src/index.ts";
import type { MemoryAccessContext } from "../../../../packages/memory/src/index.ts";
import {
  applyEditOperationsToBlocks,
  formatNoteBlockMarkdown,
  NoteNotFoundError,
  RevisionConflictError,
  type NoteBlock,
} from "../../../../packages/notes/src/index.ts";
import {
  CompartmentEnvelopeStore,
  assertArtifactsDirIntegrity,
} from "../../../../packages/ports/src/effects/index.ts";
import {
  PathGuard,
  PlainFolderPort,
  PreStateMismatchError,
} from "../../../../packages/ports/src/fs/index.ts";
import {
  scrubSecretPatterns,
  type OutboundLeakFirewall,
  type OutputRedactor,
} from "../../../../packages/secrets/src/index.ts";
import { deriveActorId, isUnrestrictedHuman } from "../routes/helpers.ts";
import { computeSpaceMandateFingerprint } from "../services/trust-cells.ts";
import {
  isBotCompartmentShredded,
  isCompartmentShreddedAnywhere,
  isSpaceCompartmentShredded,
} from "../runtime/basis.ts";
import { emitS2NoteUpdatedEvents } from "./note-events.ts";
import {
  compileXlsxWorkbookPayload,
  isXlsxPath,
  isXlsxWorkbookPayload,
  renderExistingXlsxForDiff,
} from "./office-document-tools.ts";
import type { DaemonStore } from "../stores/daemon-store.ts";
import type {
  ActiveS2RunAbort,
  ActiveS2RunAbortReason,
  DaemonAuthContext,
  RouteSafeDaemonDeps,
} from "../types.ts";

export { purgeBotOwnedSpaceS2Artifacts } from "./trajectory-store.ts";

export const S2_CONFIRM_PROGRAM_HASH = crypto
  .createHash("sha256")
  .update("silan:s2:confirmation:v1")
  .digest("hex");

const spaceBatchQueues = new Map<string, Promise<void>>();

/** Serializes concurrent S2 batch co-edit, resume, and undo mutations within the same Space. */
export async function withSpaceBatchMutex<T>(spaceId: string, fn: () => Promise<T>): Promise<T> {
  const prev = spaceBatchQueues.get(spaceId) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((res) => {
    release = res;
  });
  const chained = prev.catch(() => {}).then(() => current);
  spaceBatchQueues.set(spaceId, chained);
  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (spaceBatchQueues.get(spaceId) === chained) {
      spaceBatchQueues.delete(spaceId);
    }
  }
}

const AUTHORITY_REVOCATION_ABORT_REASONS = new Set([
  "AuthorityFlipped",
  "MandateFlipped",
  "DeliberationFlipped",
  "BotArchived",
  "SpaceBotMuted",
  "SpaceBotDetached",
  "TrustCellFrozen",
  "TrustCellRevoked",
  "GrantRevoked",
]);

export function abortS2RunsForTarget(
  aborts: Map<string, ActiveS2RunAbort> | undefined,
  target: {
    spaceId?: string;
    botId?: string | null;
    ownerActorId?: string;
    excludeAgentOwners?: boolean;
  },
  reason: string,
  opts?: { abortReason?: ActiveS2RunAbortReason },
): void {
  if (!aborts) return;
  if (
    target.spaceId === undefined &&
    target.botId === undefined &&
    target.ownerActorId === undefined
  ) {
    return;
  }
  const resolvedAbortReason: ActiveS2RunAbortReason | undefined =
    opts?.abortReason ?? (AUTHORITY_REVOCATION_ABORT_REASONS.has(reason) ? "authority_revoked" : undefined);
  for (const entry of aborts.values()) {
    const matchSpace = target.spaceId === undefined || entry.spaceId === target.spaceId;
    const matchBot = target.botId === undefined || entry.botId === target.botId;
    const matchOwner = target.ownerActorId === undefined || entry.ownerActorId === target.ownerActorId;
    const matchNotAgent = !target.excludeAgentOwners || !entry.ownerActorId?.startsWith("agent:");
    if (matchSpace && matchBot && matchOwner && matchNotAgent) {
      entry.steerQueue?.close();
      if (!entry.controller.signal.aborted) {
        if (resolvedAbortReason && entry.abortReason === undefined) {
          entry.abortReason = resolvedAbortReason;
        }
        entry.controller.abort(new Error(reason));
      }
    }
  }
}

export function mintSpaceS2Cap(params: {
  deps: RouteSafeDaemonDeps;
  spaceId: string | null;
  compartmentId: string;
  subject: string;
  allowedRights: readonly Right[];
  allowFileWrite?: boolean;
  ttlMs?: number;
  /** Optional strict wall-clock expiration ceiling (ms); never rounds up past this deadline. */
  maxExpiresAtMs?: number;
  /** Optional strict relative TTL ceiling (ms); allows lifetimes down to 1ms when passed. */
  strictMaxTtlMs?: number;
}): CapToken {
  const bootNow = params.deps.kernel.clock.bootNowMs();
  let ttl = Math.max(30_000, params.ttlMs ?? 10 * 60_000);
  let strictCeilingMs: number | null = null;
  if (params.maxExpiresAtMs !== undefined) {
    if (!Number.isFinite(params.maxExpiresAtMs)) {
      throw new Error("CapExpirationInvalid: maxExpiresAtMs must be a finite timestamp");
    }
    const wallNow = params.deps.kernel.clock.wallNowMs();
    strictCeilingMs = Math.floor(params.maxExpiresAtMs - wallNow);
  }
  if (params.strictMaxTtlMs !== undefined) {
    if (!Number.isFinite(params.strictMaxTtlMs)) {
      throw new Error("CapExpirationInvalid: strictMaxTtlMs must be a finite duration");
    }
    const maxTtl = Math.floor(params.strictMaxTtlMs);
    strictCeilingMs = strictCeilingMs === null ? maxTtl : Math.min(strictCeilingMs, maxTtl);
  }
  if (strictCeilingMs !== null) {
    if (strictCeilingMs <= 0) {
      throw new Error(
        `CapDeadlineExpired: strict cap expiration deadline already passed (remainingMs=${strictCeilingMs})`,
      );
    }
    const requestedTtl =
      params.ttlMs !== undefined && Number.isFinite(params.ttlMs)
        ? Math.max(1, Math.floor(params.ttlMs))
        : 10 * 60_000;
    ttl = Math.max(1, Math.min(requestedTtl, strictCeilingMs));
  }
  const expiresBootMs = bootNow + ttl;
  if (!Number.isSafeInteger(expiresBootMs) || expiresBootMs < bootNow) {
    throw new Error("CapExpirationInvalid: cap expiration overflows safe boot timestamp");
  }
  const rights = new Set<Right>(params.allowedRights);
  rights.add("ReadPlain");
  if (params.spaceId === null) rights.delete("Commit");
  const canWriteFiles = rights.has("Commit") && (params.allowFileWrite ?? true) && params.spaceId !== null;
  const target = params.spaceId ? `space:${params.spaceId}` : `compartment:${params.compartmentId}`;
  return {
    id: `cap_s2_${crypto.randomUUID().slice(0, 12)}`,
    issuer: "daemon-s2",
    subject: params.subject,
    compartment: params.compartmentId,
    allowedActions: [
      ...[...rights].map((right) => ({ right, target, purpose: "*", worldScope: "real" as const })),
      ...(canWriteFiles ? [{ right: "Commit" as const, target: "*", purpose: "file_write", worldScope: "real" as const }] : []),
    ],
    issuedEpoch: params.deps.kernel.getAuthorityEpoch(),
    execExpiresBootMs: expiresBootMs,
    kekExpiresBootMs: expiresBootMs,
    worldScope: "real",
    maxDisclosureBits: 0,
  };
}

export function createS2FolderPort(deps: RouteSafeDaemonDeps, space: Space): PlainFolderPort {
  deps.kernel.getActiveKekBuffer(space.compartmentId);
  if (space.mountedFolders.length === 0) {
    throw new Error(`NoMountedFolders: space '${space.id}' has no mounted folders configured`);
  }
  return new PlainFolderPort({
    kernel: deps.kernel,
    spaceId: space.id,
    compartmentId: space.compartmentId,
    mountedFolders: space.mountedFolders,
    secretsDir: deps.kekManager.secretsDir,
    nowMs: deps.nowMs,
  });
}

function resolveMountRootForPath(mountedFolders: readonly string[], canonicalPath: string): string {
  for (const m of mountedFolders) {
    const prefix = m.endsWith(path.sep) ? m : `${m}${path.sep}`;
    if (canonicalPath === m || canonicalPath.startsWith(prefix)) return m;
  }
  return mountedFolders[0] ?? path.dirname(canonicalPath);
}

function renderBlocksForDiff(title: string, blocks: readonly NoteBlock[]): string {
  const body = blocks.map((b) => formatNoteBlockMarkdown(b, { includeAnchors: false })).join("\n\n");
  return `# ${title}\n\n${body}\n`;
}

export interface CreateS2BackendParams {
  deps: RouteSafeDaemonDeps;
  auth: DaemonAuthContext;
  /**
   * Read-only server-computed owner eligibility boolean (derived from original request auth at route boundary).
   * Keeps space-scoped execution backends isolated without passing raw unrestricted `auth` to executors/tools.
   */
  ownerGrantEligible?: boolean;
  space: Space | null;
  bot?: Bot | null;
  actorId: string;
  actorScope?: string;
  runId: string | null;
  memoryCtx?: MemoryAccessContext;
  redactor?: OutputRedactor;
  leakFirewall?: OutboundLeakFirewall;
  validateRunBasis?: () => { ok: true } | { ok: false; reason: string };
  onBeforeMutatingEffect?: (effectRef: string) => void;
  onNotePatchCommitted?: (committed: { readonly noteId: string; readonly revision: number }) => void;
  onNotePatchFailed?: (noteId: string) => void;
  /** Optional platform override for deterministic cross-platform sandbox verification. */
  platform?: NodeJS.Platform;
}

/**
 * Downgrades a Space execution carrier's `DaemonAuthContext` to `space.id` without widening
 * an already-scoped or cross-space caller. Leaves non-space contexts (`space === null`, e.g. Bot Home) unchanged.
 */
export function scopeAuthToSpace(auth: DaemonAuthContext, space: Space | null): DaemonAuthContext {
  if (!space) return auth;
  if (auth.spaceId !== undefined && auth.spaceId !== space.id) return auth;
  return { ...auth, spaceId: space.id };
}

/**
 * Derives the server-verified read-only `ownerGrantEligible` fact from the original request `auth`
 * BEFORE downgrading the execution carrier with `scopeAuthToSpace`.
 * A space-scoped token (`auth.spaceId !== undefined`) never satisfies `isUnrestrictedHuman(auth)`
 * and can never impersonate the owner.
 */
export function resolveSpaceOwnerGrantEligible(params: {
  deps: Pick<RouteSafeDaemonDeps, "authorizationMode">;
  auth: DaemonAuthContext;
  space: Space | null;
  bot?: Bot | null;
  actorId: string;
  actorScope?: string;
}): boolean {
  const { deps, auth, space, bot, actorId, actorScope } = params;
  if (deps.authorizationMode !== "explicit_default_b") return false;
  if (!space || (bot !== null && bot !== undefined)) return false;
  if (!isUnrestrictedHuman(auth)) return false;
  const authActorId = deriveActorId(auth);
  if (
    authActorId === "human:unknown" ||
    authActorId === "human:anonymous" ||
    actorId !== authActorId
  ) {
    return false;
  }
  if (actorScope !== undefined && actorScope !== "silan:brain") return false;
  return (
    space.spaceKind === "personal" &&
    space.status === "active" &&
    space.lifecycleState === "active" &&
    space.archivedAtMs === null
  );
}

const SHREDDED_S2_FIBER_META_PREFIX = "shredded_s2_fiber_sha256:";

function hashS2FiberId(spaceId: string, fiberId: string): string {
  return crypto.createHash("sha256").update(`${spaceId}:${fiberId}`).digest("hex");
}

export function isS2FiberShredded(store: Pick<DaemonStore, "hasMetaFlag">, spaceId: string, fiberId: string): boolean {
  return store.hasMetaFlag(`${SHREDDED_S2_FIBER_META_PREFIX}${hashS2FiberId(spaceId, fiberId)}`);
}

export function createS2BatchSagaBackend(
  params: CreateS2BackendParams & { space: Space },
): S2BatchSagaBackend {
  const { deps, auth, space, bot, actorId, runId } = params;
  const noteAuthor: "silan" | "persona" = bot || !auth.isHuman ? "persona" : "silan";
  const actorScope =
    params.actorScope ??
    (bot ? `bot:${bot.id}` : auth.isHuman ? "silan:brain" : `agent:${auth.principal?.trim() || "unknown"}`);
  const spaceScopedAuth = scopeAuthToSpace(auth, space);
  const firewall =
    params.leakFirewall ??
    (typeof deps.getLeakFirewallForSpace === "function"
      ? deps.getLeakFirewallForSpace(space.id)
      : deps.getLeakFirewallForAuth(spaceScopedAuth));
  const namedRedactor = deps.getRedactorForSpace(space.id);
  const redactDiffText = (diff: string): string => {
    let out = namedRedactor.size() > 0 ? namedRedactor.redactText(diff) : diff;
    if (params.redactor && params.redactor !== namedRedactor && params.redactor.size() > 0) {
      out = params.redactor.redactText(out, { anonymous: true });
    }
    if (deps.redactor && deps.redactor !== namedRedactor && deps.redactor.size() > 0) {
      out = deps.redactor.redactText(out, { anonymous: true });
    }
    return scrubSecretPatterns(out);
  };
  const getPort = () => createS2FolderPort(deps, deps.store.getSpace(space.id) ?? space);
  const getLiveAuthorizationMode = (): S2AuthorizationMode => deps.authorizationMode ?? "legacy_trust_cell";
  const authActorId = deriveActorId(auth);
  const authMatchesSpaceHuman =
    auth.isHuman === true &&
    actorId === authActorId &&
    (auth.spaceId === undefined || auth.spaceId === space.id);
  const derivedOwnerEligible =
    params.ownerGrantEligible !== undefined
      ? params.ownerGrantEligible === true && authMatchesSpaceHuman
      : isUnrestrictedHuman(auth) &&
        authMatchesSpaceHuman &&
        authActorId !== "human:unknown" &&
        authActorId !== "human:anonymous";
  const baseOwnerGrantEligible =
    derivedOwnerEligible &&
    (bot === null || bot === undefined) &&
    actorScope === "silan:brain" &&
    actorId.startsWith("human:") &&
    actorId !== "human:unknown" &&
    actorId !== "human:anonymous";
  const isLiveOwnerGrantEligible = (): boolean =>
    getLiveAuthorizationMode() === "explicit_default_b" && baseOwnerGrantEligible;

  const isExplicitDefaultBEligible = (): boolean => {
    if (!isLiveOwnerGrantEligible()) return false;
    const liveSpace = deps.store.getSpace(space.id);
    return Boolean(
      liveSpace &&
        liveSpace.spaceKind === "personal" &&
        liveSpace.status === "active" &&
        liveSpace.lifecycleState === "active" &&
        liveSpace.archivedAtMs === null,
    );
  };

  return {
    spaceId: space.id,
    compartmentId: space.compartmentId,
    kekId: space.compartmentId,
    actorScope,
    noteAuthor,
    actorId,
    botId: bot?.id ?? null,
    botCompartmentId: bot?.compartmentId ?? null,
    runId,
    get authorizationMode() {
      return getLiveAuthorizationMode();
    },
    get ownerGrantEligible() {
      return isLiveOwnerGrantEligible();
    },
    isExplicitDefaultBEligible,
    getWorkspaceGrantEvalContext: () => {
      const liveSpace = deps.store.getSpace(space.id) ?? space;
      let budgetExhausted = false;
      if (typeof deps.store.getSpendSummary === "function") {
        try {
          const summary = deps.store.getSpendSummary({ excludeIsolatedRuns: true });
          budgetExhausted = summary.remainingDailyUsd <= 0;
        } catch {
          budgetExhausted = false;
        }
      }
      return {
        isUnrestrictedHuman: isLiveOwnerGrantEligible(),
        callerActorId: actorId,
        spaceKind: liveSpace.spaceKind,
        spaceStatus: liveSpace.status,
        spaceLifecycleState: liveSpace.lifecycleState,
        spaceArchivedAtMs: liveSpace.archivedAtMs,
        compartmentShredded: isSpaceCompartmentShredded(deps, liveSpace),
        clockTrapped: deps.kernel.isClockTrapped(),
        budgetExhausted,
      };
    },
    findActiveWorkspaceGrant: (canonicalMountRoot) =>
      deps.workspaceGrantStore?.findActiveGrant({ spaceId: space.id, canonicalMountRoot }),
    getWorkspaceGrantById: (grantId) => deps.workspaceGrantStore?.getGrant(grantId),
    listActiveWorkspaceGrants: () =>
      deps.workspaceGrantStore?.listGrants(space.id, { activeOnly: true }) ?? [],
    verifyActiveWorkspaceGrant: ({
      grantId,
      grantVersion,
      canonicalMountRoot,
      authorityEpoch,
      mandateFingerprint,
      nowMs,
    }) => {
      if (!deps.workspaceGrantStore) return { ok: false, reason: "grant_store_disabled" };
      const check = deps.workspaceGrantStore.verifyActiveGrantVersion({
        expectedRef: { grantId, grantVersion },
        expectedSpaceId: space.id,
        expectedCompartmentId: space.compartmentId,
        expectedOwnerActorId: actorId,
        expectedCanonicalMountRoot: canonicalMountRoot,
        currentAuthorityEpoch: authorityEpoch,
        currentMandateFingerprint: mandateFingerprint,
        clockTrapped: deps.kernel.isClockTrapped(),
        nowMs,
      });
      return check.ok ? { ok: true } : { ok: false, reason: check.reason };
    },
    attenuateBatchCapForGrant: ({ baseCap, grant, nowMs }) => {
      const bootNow = deps.kernel.clock.bootNowMs();
      const baseCapRemainingMs = baseCap.execExpiresBootMs - bootNow;
      const ttlRes = computeShortLivedBatchCapTtlMs({ grant, nowMs, baseCapRemainingMs });
      if (!ttlRes.ok) return { ok: false, reason: ttlRes.reason };
      try {
        const minted = mintSpaceS2Cap({
          deps,
          spaceId: space.id,
          compartmentId: space.compartmentId,
          subject: baseCap.subject,
          allowedRights: ["ReadPlain", "Propose", "Commit"],
          allowFileWrite: true,
          ttlMs: ttlRes.ttlMs,
          strictMaxTtlMs: ttlRes.strictMaxTtlMs,
          ...(ttlRes.maxExpiresAtMs !== null ? { maxExpiresAtMs: ttlRes.maxExpiresAtMs } : {}),
        });
        const execExpiresBootMs = Math.min(minted.execExpiresBootMs, baseCap.execExpiresBootMs);
        const kekExpiresBootMs = Math.min(minted.kekExpiresBootMs, baseCap.kekExpiresBootMs);
        if (execExpiresBootMs <= bootNow || kekExpiresBootMs <= bootNow) {
          return { ok: false, reason: "cap_expired" };
        }
        return {
          ok: true,
          cap: {
            ...minted,
            execExpiresBootMs,
            kekExpiresBootMs,
          },
        };
      } catch (err) {
        return { ok: false, reason: err instanceof Error ? err.message : "cap_attenuation_failed" };
      }
    },
    isActiveCanonicalMountRoot: (canonicalMountRoot) => {
      const liveSpace = deps.store.getSpace(space.id);
      if (!liveSpace || liveSpace.mountedFolders.length === 0) return false;
      try {
        const guard = new PathGuard({
          mountedFolders: liveSpace.mountedFolders,
          secretsDir: deps.kekManager.secretsDir,
          preimageDir: path.join(deps.dataDir, "preimages"),
          kernelDir: deps.kernel.dir,
        });
        return guard.getCanonicalMounts().includes(canonicalMountRoot);
      } catch {
        return false;
      }
    },
    createWorkspaceGrantFromProposal: ({ proposal, sourceFiberId, sourceBatchId }) => {
      if (!deps.workspaceGrantStore || !deps.workspaceGrantStore.hasSchema()) {
        return { status: "failed", reason: "WorkspaceGrantStoreDisabled" };
      }
      const created = deps.workspaceGrantStore.createGrant({
        compartmentId: space.compartmentId,
        spaceId: proposal.spaceId,
        ownerActorId: proposal.ownerActorId,
        actorScope: proposal.actorScope,
        actionClass: proposal.actionClass,
        effectClass: proposal.effectClass,
        canonicalMountRoot: proposal.canonicalMountRoot,
        authorityEpoch: proposal.authorityEpoch,
        mandateFingerprint: proposal.mandateFingerprint,
        term: proposal.term,
        sourceFiberId,
        sourceBatchId,
        proposalDigestSha256: proposal.proposalDigestSha256,
      });
      if (created.event) {
        deps.store.emitEvent(created.event);
      }
      return {
        status: "created",
        grantId: created.grant.id,
        grantVersion: created.grant.grantVersion,
        term: created.grant.term,
      };
    },
    noteActiveRunGrantScope: ({ grantId, canonicalMountRoot }) => {
      if (!runId || !deps.activeS2RunAborts) return;
      const entry = deps.activeS2RunAborts.get(runId);
      if (!entry) return;
      if (grantId) {
        entry.activeGrantIds ??= new Set();
        entry.activeGrantIds.add(grantId);
      }
      if (canonicalMountRoot) {
        entry.activeMountRoots ??= new Set();
        entry.activeMountRoots.add(canonicalMountRoot);
      }
    },
    authorityEpoch: () => deps.kernel.getAuthorityEpoch(),
    mandateFingerprint: () => computeSpaceMandateFingerprint(deps.store, space.id),
    prestateBudgetBytes: () => deps.prestateBudgetBytes ?? S2_COEDIT_DEFAULT_PRESTATE_BUDGET_BYTES,
    validateRunBasis: () => {
      if (isSpaceCompartmentShredded(deps, space)) return { ok: false, reason: "compartment_shredded" };
      const liveSpace = deps.store.getSpace(space.id);
      if (!liveSpace || liveSpace.lifecycleState === "archived") return { ok: false, reason: "space_archived" };
      if (params.validateRunBasis) return params.validateRunBasis();
      return { ok: true };
    },
    validateOriginatingActor: ({ botId, botCompartmentId, filesCount, notesCount }) => {
      if (botCompartmentId && isCompartmentShreddedAnywhere(deps, botCompartmentId)) {
        return { ok: false, shredded: true, reason: `bot compartment '${botCompartmentId}' was crypto-shredded` };
      }
      if (!botId) return { ok: true };
      const curBot = deps.store.bots.getBot(botId);
      if (!curBot) return { ok: false, shredded: false, reason: `BotNotFound: '${botId}'` };
      if (isBotCompartmentShredded(deps, curBot)) {
        return { ok: false, shredded: true, reason: `bot '${botId}' was crypto-shredded` };
      }
      if (curBot.lifecycleState === "archived") {
        return { ok: false, shredded: false, reason: `BotArchived: '${botId}'` };
      }
      const mount = deps.store.bots.listSpaceBots(space.id).find((sb) => sb.botId === curBot.id);
      if (!mount || mount.status !== "active") {
        return { ok: false, shredded: false, reason: `BotNotActiveInSpace: '${botId}'` };
      }
      const effCap = attenuateBotCapPreset(curBot.capPreset, mount.capCeiling);
      const needsCommit = filesCount > 0 || notesCount > 0;
      if (
        (needsCommit && !effCap.allowedRights.includes("Commit")) ||
        (!needsCommit && !effCap.allowedRights.includes("Propose")) ||
        (filesCount > 0 && !effCap.allowFileWrite)
      ) {
        return { ok: false, shredded: false, reason: `CapCeilingDenied: bot '${botId}' no longer holds required write capability` };
      }
      return { ok: true };
    },
    redactDiffText,
    withSpaceBatchMutex: (fn) => withSpaceBatchMutex(space.id, fn),
    async preflightFile(patch) {
      const port = getPort();
      const mounts = port.getMountedFolders();
      const baseDir = mounts[0]!;
      const resolvedInput = path.isAbsolute(patch.path) ? patch.path : path.resolve(baseDir, patch.path);
      let currentExisted = false;
      let currentContent = "";
      let currentRawBytes: Buffer | null = null;
      let currentSha256: string | null = null;
      let canonicalPath = resolvedInput;
      try {
        const read = port.readFile(resolvedInput);
        currentExisted = true;
        currentContent = read.text;
        currentRawBytes = read.content;
        currentSha256 = read.sha256;
        canonicalPath = read.path;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const code = (err as NodeJS.ErrnoException | null)?.code;
        if (!msg.includes("FileNotFound") && code !== "ENOENT") throw err;
        canonicalPath = port.resolveSafePath(resolvedInput);
      }

      const preOk =
        patch.expectedPreState.existed === currentExisted &&
        (currentExisted
          ? patch.expectedPreState.sha256 === currentSha256
          : patch.expectedPreState.sha256 === null);
      if (!preOk) {
        throw new PreStateMismatchError(patch.path, patch.expectedPreState, {
          existed: currentExisted,
          sha256: currentSha256,
        });
      }

      const isXlsxCodec =
        isXlsxPath(canonicalPath) &&
        typeof patch.newContent === "string" &&
        isXlsxWorkbookPayload(patch.newContent);
      if (currentExisted && isXlsxCodec && currentRawBytes) {
        currentContent = renderExistingXlsxForDiff(currentRawBytes, path.basename(canonicalPath));
      }

      const mountRoot = resolveMountRootForPath(mounts, canonicalPath);
      const bytesChanged = isXlsxCodec
        ? Math.max(compileXlsxWorkbookPayload(patch.newContent!).byteLength, currentRawBytes?.byteLength ?? 0)
        : patch.newContent !== undefined
          ? Math.max(Buffer.byteLength(patch.newContent, "utf8"), Buffer.byteLength(currentContent, "utf8"))
          : 0;
      return { canonicalPath, mountRoot, currentExisted, currentContent, currentSha256, bytesChanged };
    },
    async preflightNote(patch, authorOverride) {
      const note = deps.noteStore.getNote(patch.noteId);
      if (!note || note.spaceId !== space.id) throw new NoteNotFoundError(patch.noteId);
      if (note.revision !== patch.baseRevision) {
        throw new RevisionConflictError({
          noteId: note.id,
          expectedRevision: patch.baseRevision,
          actualRevision: note.revision,
          conflicts: [
            {
              blockId: note.id,
              kind: "revision_stale",
              reason: `Expected revision ${patch.baseRevision}, got ${note.revision}`,
            },
          ],
        });
      }
      const previewBlocks = applyEditOperationsToBlocks({
        current: note,
        operations: patch.operations,
        callerAuthor: authorOverride?.noteAuthor ?? noteAuthor,
        callerActorId: authorOverride?.actorId ?? actorId,
        nextRevision: note.revision + 1,
        now: deps.nowMs(),
      });
      const currentRendered = renderBlocksForDiff(note.title, note.blocks);
      const previewRendered = renderBlocksForDiff(patch.title ?? note.title, previewBlocks);
      const bytesChanged = Math.max(
        Buffer.byteLength(currentRendered, "utf8"),
        Buffer.byteLength(previewRendered, "utf8"),
      );
      return { currentRevision: note.revision, currentTitle: note.title, currentRendered, previewRendered, bytesChanged };
    },
    inspectOutboundLeak(content, _label, baselineContent) {
      const verdict = firewall.inspect(content);
      if (verdict.action !== "block") return { allowed: true };
      const highFindings = verdict.findings.filter((f) => f.confidence === "high");
      if (baselineContent === undefined) {
        return { allowed: false, reason: verdict.findings.map((f) => f.kind).join(",") || "outbound_leak_blocked" };
      }
      const keyOf = (f: { ruleId: string; kind: string; view: string; secretName?: string; maskedPreview: string }) =>
        `${f.ruleId}\0${f.kind}\0${f.view}\0${f.secretName ?? f.maskedPreview}`;
      const baseCounts = new Map<string, number>();
      for (const bf of firewall.inspect(baselineContent).findings) {
        if (bf.confidence !== "high") continue;
        const k = keyOf(bf);
        baseCounts.set(k, (baseCounts.get(k) ?? 0) + 1);
      }
      const newlyBlocked: string[] = [];
      for (const f of highFindings) {
        const k = keyOf(f);
        const rem = baseCounts.get(k) ?? 0;
        if (rem > 0) baseCounts.set(k, rem - 1);
        else newlyBlocked.push(f.kind);
      }
      if (newlyBlocked.length > 0) {
        return { allowed: false, reason: [...new Set(newlyBlocked)].join(",") || "outbound_leak_blocked" };
      }
      return { allowed: true };
    },
    saveBatchManifest(manifest) {
      params.onBeforeMutatingEffect?.(`batch:${manifest.batchId}`);
      deps.envelopeStore.saveCompartmentArtifact(
        space.compartmentId,
        "sessions",
        `batch_${manifest.batchId}`,
        manifest,
        deps.nowMs(),
      );
    },
    loadBatchManifest(batchId) {
      const raw = deps.envelopeStore.loadCompartmentArtifact<unknown>(
        space.compartmentId,
        "sessions",
        `batch_${batchId}`,
      );
      return raw ? BatchCoEditManifestSchema.parse(raw) : undefined;
    },
    listBatchManifests() {
      const ids = deps.envelopeStore.listCompartmentArtifactIds(space.compartmentId, "sessions", "batch_");
      const out: BatchCoEditManifest[] = [];
      for (const id of ids) {
        try {
          const raw = deps.envelopeStore.loadCompartmentArtifact<unknown>(space.compartmentId, "sessions", id);
          if (raw) out.push(BatchCoEditManifestSchema.parse(raw));
        } catch {
          continue;
        }
      }
      return out.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
    },
    saveSuspendedFiber(state) {
      params.onBeforeMutatingEffect?.(`fiber:${state.fiberId}`);
      deps.envelopeStore.saveCompartmentArtifact(
        space.compartmentId,
        "sessions",
        `s2_fiber_${state.fiberId}`,
        state,
        deps.nowMs(),
      );
    },
    loadSuspendedFiber(fiberId) {
      const raw = deps.envelopeStore.loadCompartmentArtifact<unknown>(
        space.compartmentId,
        "sessions",
        `s2_fiber_${fiberId}`,
      );
      return raw ? S2SuspendedFiberStateSchema.parse(raw) : undefined;
    },
    isFiberShredded(fiberId) {
      return isS2FiberShredded(deps.store, space.id, fiberId);
    },
    applyNoteBatch(items) {
      params.onBeforeMutatingEffect?.(`note_batch:${items.map((i) => i.noteId).join(",")}`);
      const applied = deps.noteStore.applyBatchEdits(
        items.map((it) => ({
          noteId: it.noteId,
          batchId: it.batchId ?? null,
          input: {
            baseRevision: it.baseRevision,
            operations: it.operations,
            author: it.author,
            actorId: it.actorId,
            spaceId: space.id,
            title: it.title,
            tags: it.tags,
            batchId: it.batchId ?? null,
          },
        })),
      );
      const updatedBlockIdsByNote = new Map<string, string[]>();
      for (let idx = 0; idx < applied.length; idx++) {
        const outcome = applied[idx]!;
        const reqItem = items[idx]!;
        const changed = new Set<string>();
        for (const op of reqItem.operations) {
          if (op.op === "insert") {
            if (op.id) changed.add(op.id);
          } else {
            changed.add(op.blockId);
          }
        }
        const prevHashes = new Map(outcome.priorSnapshot.blocks.map((b) => [b.id, b.contentHash]));
        for (const blk of outcome.updated.blocks) {
          if (prevHashes.get(blk.id) !== blk.contentHash) changed.add(blk.id);
        }
        updatedBlockIdsByNote.set(outcome.noteId, [...changed]);
      }
      emitS2NoteUpdatedEvents({
        deps,
        notes: applied.map((a) => a.updated),
        source: "batch_apply",
        primarySpaceId: space.id,
        updatedBlockIdsByNote,
        redactErrorMessage: redactDiffText,
      });
      return applied.map((a) => a.priorSnapshot);
    },
    restoreNoteBatch(items) {
      const priorByNoteId = new Map<string, Map<string, string>>();
      for (const it of items) {
        const cur = deps.noteStore.getNote(it.noteId, { spaceId: space.id });
        if (cur) {
          priorByNoteId.set(it.noteId, new Map(cur.blocks.map((b) => [b.id, b.contentHash])));
        }
      }
      const res = deps.noteStore.restoreBatchSnapshots(
        items.map((it) => ({
          ...it,
          spaceId: space.id,
        })),
      );
      if (res.status === "Restored") {
        const updatedBlockIdsByNote = new Map<string, string[]>();
        for (const doc of res.restored) {
          const prevHashes = priorByNoteId.get(doc.id) ?? new Map<string, string>();
          const nextHashes = new Map(doc.blocks.map((b) => [b.id, b.contentHash]));
          const changed = new Set<string>();
          for (const [id, hash] of prevHashes.entries()) {
            if (nextHashes.get(id) !== hash) changed.add(id);
          }
          for (const [id, hash] of nextHashes.entries()) {
            if (prevHashes.get(id) !== hash) changed.add(id);
          }
          updatedBlockIdsByNote.set(doc.id, [...changed]);
        }
        emitS2NoteUpdatedEvents({
          deps,
          notes: res.restored,
          source: "batch_restore",
          primarySpaceId: space.id,
          updatedBlockIdsByNote,
          redactErrorMessage: redactDiffText,
        });
        return { status: "Restored", restoredCount: res.restored.length };
      }
      return res;
    },
    async writeFileWithEffect(p) {
      params.onBeforeMutatingEffect?.(p.effectId);
      const port = getPort();
      const payloadToWrite: string | Buffer =
        isXlsxPath(p.path) && isXlsxWorkbookPayload(p.content)
          ? compileXlsxWorkbookPayload(p.content)
          : p.content;
      const res = port.writeFile(p.path, payloadToWrite, {
        effectId: p.effectId,
        expectedPreState: p.expectedPreState,
        createParents: p.createParents,
        cap: p.cap,
        authorizedByHuman: p.authorizedByHuman,
      });
      if (res.state === "Confirmed") {
        return { effectId: res.effectId, state: "Confirmed", sha256: res.postHash };
      }
      if (res.state === "OutcomeUnknown") {
        return { effectId: res.effectId, state: "OutcomeUnknown", sha256: res.postHash };
      }
      if (res.state === "Prepared" || res.state === "Authorized") {
        try {
          deps.kernel.cancelEffect(res.effectId);
        } catch {
          // best-effort cancel before triggering Saga rollback
        }
        throw new Error(`FileEffectNotConfirmed: effect '${res.effectId}' halted in state ${res.state}`);
      }
      if (res.state === "Reconciled" && res.conflictPath) {
        try {
          const mounts = port.getMountedFolders();
          const absConflict = path.resolve(res.conflictPath);
          const insideMount = mounts.some((m) => {
            const pfx = m.endsWith(path.sep) ? m : `${m}${path.sep}`;
            return absConflict.startsWith(pfx);
          });
          if (insideMount) {
            const st = fs.lstatSync(absConflict);
            if (!st.isSymbolicLink() && st.isFile()) fs.unlinkSync(absConflict);
          }
        } catch {
          // best-effort cleanup of Ring-0 ConflictDraft aborted batch payload
        }
      }
      throw new Error(
        `FileEffectReconciledNotConfirmed: effect '${res.effectId}' settled as ${res.state} (${res.outcomeDetail ?? "aborted"})`,
      );
    },
    async undoFileEffect(effectId) {
      const port = getPort();
      const res = port.undoFileEffect(effectId, { authorizedByHuman: true });
      if (res.status === "Undone") return { status: "Undone" };
      if (res.status === "ConflictPreservedUserEdit") {
        return { status: "ConflictPreservedUserEdit", conflictPath: res.conflictPath };
      }
      throw new Error(`UndoPendingApproval: effect '${effectId}' requires explicit approval`);
    },
    getKernelEffectState(effectId) {
      const eff = deps.kernel.getEffect(effectId);
      return typeof eff?.state === "string" ? eff.state : undefined;
    },
    emitDaemonEvent(type, payload) {
      const enrichedPayload =
        bot && !("botId" in payload)
          ? { ...payload, botId: bot.id, botCompartmentId: bot.compartmentId }
          : payload;
      deps.store.emitEvent({
        type: type as DaemonEventType,
        spaceId: space.id,
        entityId: String(payload.batchId ?? payload.fiberId ?? space.id),
        authorityEpoch: deps.kernel.getAuthorityEpoch(),
        payload: enrichedPayload,
      });
    },
    nowMs: deps.nowMs,
  };
}

/**
 * Quiescent daemon-startup Saga recovery across all non-shredded active Spaces.
 * MUST be invoked ONLY at startup right after `kernel.reconcileFileEffects()`.
 */
export async function recoverIncompleteS2BatchesOnStartup(deps: RouteSafeDaemonDeps): Promise<
  Array<{ spaceId: string; batchId: string; fromStatus: string; toStatus: string }>
> {
  const results: Array<{ spaceId: string; batchId: string; fromStatus: string; toStatus: string }> = [];
  const systemAuth: DaemonAuthContext = { ok: true, principal: "daemon:startup", isHuman: true };
  for (const space of deps.store.listSpaces({ includeArchived: true })) {
    if (isSpaceCompartmentShredded(deps, space)) continue;
    try {
      const backend = createS2BatchSagaBackend({
        deps,
        auth: systemAuth,
        space,
        actorId: "daemon:startup",
        runId: null,
      });
      const recovered = await recoverIncompleteBatchCoEdits({ backend, kernel: deps.kernel });
      for (const r of recovered) results.push({ spaceId: space.id, ...r });
    } catch {
      continue;
    }
  }
  return results;
}
