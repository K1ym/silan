import crypto from "node:crypto";
import path from "node:path";
import {
  computeWorkspaceGrantProposalDigest,
  computeWorkspaceGrantRevokeProposalDigest,
  resolveWorkspaceGrantTerm,
  type S2BatchSagaBackend,
  type S2ConfirmationToolResult,
  type S2RequestConfirmationArgs,
  type TrustCellStore,
  type WorkspaceGrantStore,
} from "../../../../packages/cognition/src/index.ts";
import {
  BatchCoEditManifestSchema,
  S2SuspendedFiberStateSchema,
  WORKSPACE_GRANT_EFFECT_CLASS,
  WORKSPACE_GRANT_FILES_PATCH_BATCH_ACTION_CLASS,
  WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE,
  WorkspaceGrantProposalSchema,
  WorkspaceGrantRevokeProposalSchema,
  type Bot,
  type S2SuspendedFiberState,
  type Space,
  type WorkspaceGrant,
} from "../../../../packages/contracts/src/index.ts";
import { PathGuard, canonicalizeBestEffort, isPathWithin } from "../../../../packages/ports/src/fs/index.ts";
import { S2_CONFIRM_PROGRAM_HASH, withSpaceBatchMutex } from "../s2/saga-backend.ts";
import { deleteS2ResumeSnapshot } from "../s2/trajectory-store.ts";
import { computeSpaceMandateFingerprint } from "./trust-cells.ts";
import type {
  ActiveS2RunAbort,
  AuthSecurityDeps,
  CognitionRuntimeDeps,
  RouteSafeDaemonDeps,
  RouteStorageCoreDeps,
  S2Deps,
} from "../types.ts";

export type WorkspaceGrantServiceDeps = Pick<
  RouteStorageCoreDeps,
  "dataDir" | "kernel" | "store" | "envelopeStore" | "nowMs"
> &
  Pick<AuthSecurityDeps, "kekManager"> &
  Pick<CognitionRuntimeDeps, "trustCellStore" | "workspaceGrantStore"> &
  Pick<S2Deps, "activeS2RunAborts">;

export type WorkspaceGrantFlipDeps = Pick<RouteStorageCoreDeps, "store"> &
  Pick<CognitionRuntimeDeps, "trustCellStore" | "workspaceGrantStore">;

export interface RevokeWorkspaceGrantThreeStepOutcome {
  readonly grant: WorkspaceGrant;
  readonly changed: boolean;
  readonly alreadyRevoked: boolean;
  readonly alreadyExpired: boolean;
  readonly previousGrantVersion: number;
  readonly revokedTrustCellIds: string[];
  readonly abortedRunCount: number;
  readonly conservativeSpaceAbortCount: number;
  readonly staledFiberIds: string[];
}

function safeCanonicalizePath(raw: string): string | null {
  try {
    if (!raw || (!path.isAbsolute(raw) && !/^[A-Za-z]:[\\/]/.test(raw))) return null;
    return canonicalizeBestEffort(raw);
  } catch {
    return null;
  }
}

/**
 * Rank-8 path-matching helper for single-tx TrustCell revocation (keeps `packages/cognition` free of `packages/ports`).
 * Matches both the exact canonical mount root and any descendant subdirectory TrustCells (`plain_folder` & `s2`).
 */
export function findLegacyTrustCellIdsWithinMountRoot(
  trustCellStore: TrustCellStore,
  spaceId: string,
  canonicalMountRoot: string,
): string[] {
  const matched: string[] = [];
  for (const cell of trustCellStore.listCells(spaceId)) {
    if (cell.state === "revoked") continue;
    const rawMatch = cell.targetScope === canonicalMountRoot || isPathWithin(cell.targetScope, canonicalMountRoot);
    if (rawMatch) {
      matched.push(cell.id);
      continue;
    }
    const canonicalScope = safeCanonicalizePath(cell.targetScope);
    if (canonicalScope && (canonicalScope === canonicalMountRoot || isPathWithin(canonicalScope, canonicalMountRoot))) {
      matched.push(cell.id);
    }
  }
  return matched;
}

/** Verifies via live `PathGuard` that `canonicalMountRoot` is currently an active mounted directory of `spaceId`. */
export function isSpaceActiveCanonicalMountRoot(
  deps: Pick<RouteStorageCoreDeps, "dataDir" | "kernel" | "store"> & Pick<AuthSecurityDeps, "kekManager">,
  spaceId: string,
  canonicalMountRoot: string,
): boolean {
  const liveSpace = deps.store.getSpace(spaceId);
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
}

function abortActiveS2RunsForGrantRevocation(
  aborts: Map<string, ActiveS2RunAbort> | undefined,
  spaceId: string,
  grantId: string,
  canonicalMountRoot: string,
): { abortedRunCount: number; conservativeSpaceAbortCount: number } {
  let abortedRunCount = 0;
  let conservativeSpaceAbortCount = 0;
  if (!aborts) return { abortedRunCount, conservativeSpaceAbortCount };
  for (const entry of aborts.values()) {
    if (entry.spaceId !== spaceId) continue;
    if (entry.botId !== null) continue;
    if (entry.ownerActorId?.startsWith("agent:")) continue;
    const hasExplicitScope = Boolean(
      (entry.activeGrantIds && entry.activeGrantIds.size > 0) ||
        (entry.activeMountRoots && entry.activeMountRoots.size > 0),
    );
    const matchesExplicit = Boolean(
      entry.activeGrantIds?.has(grantId) || entry.activeMountRoots?.has(canonicalMountRoot),
    );
    if (hasExplicitScope && !matchesExplicit) continue;
    entry.steerQueue?.close();
    if (!entry.controller.signal.aborted) {
      if (entry.abortReason === undefined) {
        entry.abortReason = "authority_revoked";
      }
      entry.controller.abort(new Error("GrantRevoked"));
      abortedRunCount += 1;
      if (!hasExplicitScope) conservativeSpaceAbortCount += 1;
    }
  }
  return { abortedRunCount, conservativeSpaceAbortCount };
}

/**
 * Strict 3-step WorkspaceGrant revocation (never waits on `withSpaceBatchMutex` before persisting revocation):
 *   1. Lockless single flat tx in `cognition.sqlite`: mark grant `revoked` + bump `grantVersion` + revoke
 *      all matching/descendant legacy `TrustCell`s via `inExistingTx`, then emit `daemon_events`.
 *   2. Lockless immediate abort of matching active/queued main-agent S2 runs (preserves other directories & bots).
 *   3. Acquire `withSpaceBatchMutex` to stale only suspended fibers targeting this grant/mountRoot (including
 *      cross-mount staged batches touching this root), delete snapshots, and cancel Ring-0 effects ONLY if
 *      actually present in `Prepared`/`Authorized` state.
 */
export async function revokeWorkspaceGrantThreeStep(params: {
  deps: WorkspaceGrantServiceDeps;
  space: Space;
  grantId: string;
  reason?: string;
}): Promise<RevokeWorkspaceGrantThreeStepOutcome | undefined> {
  const { deps, space, grantId } = params;
  const grantStore = deps.workspaceGrantStore;
  if (!grantStore || !grantStore.hasSchema()) return undefined;

  const epoch = deps.kernel.getAuthorityEpoch();
  const reason = params.reason ?? "user_revoked";

  // Step 1: Lockless single-transaction persistence (revocation effective point)
  const revokeRes = grantStore.revokeGrant({
    spaceId: space.id,
    grantId,
    authorityEpoch: epoch,
    reason,
    onRevokeInTx: ({ grant }) => {
      const cellIds = findLegacyTrustCellIdsWithinMountRoot(
        deps.trustCellStore,
        grant.spaceId,
        grant.canonicalMountRoot,
      );
      if (cellIds.length === 0) return [];
      const revokedCells = deps.trustCellStore.revokeCellsByIds({
        spaceId: grant.spaceId,
        cellIds,
        authorityEpoch: epoch,
        reason: grant.revokedReason ?? reason,
        inExistingTx: true,
      });
      return revokedCells.map((c) => c.id);
    },
  });
  if (!revokeRes) return undefined;

  // Incremental review boundary #2: if the target grant was already revoked/expired (`!changed`),
  // return immediately after Step 1 so Step 2/3 never abort runs or stale fibers of a concurrently
  // re-entrusted grant on the same directory.
  if (!revokeRes.changed) {
    return {
      grant: revokeRes.grant,
      changed: false,
      alreadyRevoked: revokeRes.alreadyRevoked,
      alreadyExpired: revokeRes.alreadyExpired,
      previousGrantVersion: revokeRes.previousGrantVersion,
      revokedTrustCellIds: [],
      abortedRunCount: 0,
      conservativeSpaceAbortCount: 0,
      staledFiberIds: [],
    };
  }

  if (revokeRes.event) {
    deps.store.emitEvent(revokeRes.event);
  }
  for (const cellId of revokeRes.revokedTrustCellIds) {
    const cell = deps.trustCellStore.getCell(cellId);
    deps.store.emitEvent({
      type: "trust_cell.revoked",
      spaceId: space.id,
      entityId: cellId,
      authorityEpoch: epoch,
      payload: {
        cellId,
        reason: revokeRes.grant.revokedReason ?? reason,
        eventKind: "human_reject",
        ...(cell ? { requiredConfirmations: cell.requiredConfirmations } : {}),
      },
    });
  }

  // Step 2: Lockless immediate abort of in-flight / queued runs
  const { abortedRunCount, conservativeSpaceAbortCount } = abortActiveS2RunsForGrantRevocation(
    deps.activeS2RunAborts,
    space.id,
    revokeRes.grant.id,
    revokeRes.grant.canonicalMountRoot,
  );

  // Step 3: Acquire space batch mutex to stale only affected suspended fibers
  const staledFiberIds: string[] = [];
  const targetRoot = revokeRes.grant.canonicalMountRoot;
  await withSpaceBatchMutex(space.id, async () => {
    const fiberArtifactIds = deps.envelopeStore.listCompartmentArtifactIds(
      space.compartmentId,
      "sessions",
      "s2_fiber_",
    );
    const ts = deps.nowMs();
    for (const artId of fiberArtifactIds) {
      const raw = deps.envelopeStore.loadCompartmentArtifact<unknown>(space.compartmentId, "sessions", artId);
      const parsedFiber = S2SuspendedFiberStateSchema.safeParse(raw);
      if (!parsedFiber.success) continue;
      const fiber = parsedFiber.data;
      if (fiber.status !== "suspended" || fiber.spaceId !== space.id) continue;

      let affected =
        fiber.grantId === revokeRes.grant.id ||
        fiber.grantProposal?.canonicalMountRoot === targetRoot ||
        fiber.grantRevokeProposal?.grantId === revokeRes.grant.id ||
        fiber.grantRevokeProposal?.canonicalMountRoot === targetRoot ||
        fiber.targetMountRoot === targetRoot;

      if (!affected && fiber.batchId) {
        const rawBatch = deps.envelopeStore.loadCompartmentArtifact<unknown>(
          space.compartmentId,
          "sessions",
          `batch_${fiber.batchId}`,
        );
        const parsedBatch = BatchCoEditManifestSchema.safeParse(rawBatch);
        if (parsedBatch.success) {
          const manifest = parsedBatch.data;
          affected =
            manifest.grantId === revokeRes.grant.id ||
            manifest.targetScope === targetRoot ||
            manifest.grantProposal?.canonicalMountRoot === targetRoot ||
            manifest.files.some((f) => f.canonicalPath === targetRoot || isPathWithin(f.canonicalPath, targetRoot));
        }
      }

      if (!affected) continue;

      const updatedFiber = S2SuspendedFiberStateSchema.parse({
        ...fiber,
        status: "stale",
        staleReason: "GrantRevoked",
        updatedAtMs: ts,
      });
      deps.envelopeStore.saveCompartmentArtifact(
        space.compartmentId,
        "sessions",
        `s2_fiber_${fiber.fiberId}`,
        updatedFiber,
        ts,
      );
      try {
        deleteS2ResumeSnapshot({ dataDir: deps.dataDir, compartmentId: space.compartmentId, fiberId: fiber.fiberId });
      } catch {
        // best-effort snapshot deletion
      }
      // Only cancel Ring-0 effects that actually exist in Prepared/Authorized state (never blind-cancel batch_coedit).
      if (fiber.effectId) {
        const eff = deps.kernel.getEffect(fiber.effectId);
        if (eff && (eff.state === "Prepared" || eff.state === "Authorized")) {
          try {
            deps.kernel.cancelEffect(fiber.effectId);
          } catch {
            // best-effort cancel
          }
        }
      }
      staledFiberIds.push(fiber.fiberId);
    }
  });

  return {
    grant: revokeRes.grant,
    changed: revokeRes.changed,
    alreadyRevoked: revokeRes.alreadyRevoked,
    alreadyExpired: revokeRes.alreadyExpired,
    previousGrantVersion: revokeRes.previousGrantVersion,
    revokedTrustCellIds: revokeRes.revokedTrustCellIds,
    abortedRunCount,
    conservativeSpaceAbortCount,
    staledFiberIds,
  };
}

/**
 * Revokes all active grants (`until_revoked` and `finite`) whose canonical mount root is no longer
 * present in `newMountedFolders` (using `canonicalizeBestEffort`, closing symlink-repoint unmount gaps).
 */
export async function revokeWorkspaceGrantsOnUnmount(params: {
  deps: WorkspaceGrantServiceDeps;
  space: Space;
  newMountedFolders: readonly string[];
}): Promise<RevokeWorkspaceGrantThreeStepOutcome[]> {
  const { deps, space, newMountedFolders } = params;
  const grantStore = deps.workspaceGrantStore;
  if (!grantStore || !grantStore.hasSchema()) return [];

  const activeGrants = grantStore.listGrants(space.id, { status: "active" });
  if (activeGrants.length === 0) return [];

  const newCanonicalSet = new Set<string>();
  for (const raw of newMountedFolders) {
    const c = safeCanonicalizePath(raw);
    if (c) newCanonicalSet.add(c);
  }

  const outcomes: RevokeWorkspaceGrantThreeStepOutcome[] = [];
  for (const grant of activeGrants) {
    if (newCanonicalSet.has(grant.canonicalMountRoot)) continue;
    const res = await revokeWorkspaceGrantThreeStep({
      deps,
      space,
      grantId: grant.id,
      reason: "mount_removed",
    });
    if (res) outcomes.push(res);
  }
  return outcomes;
}

/** Synchronous Step-1 revocation of active space grants on mandate/deliberation authority flip (no DDL when disabled). */
export function revokeSpaceWorkspaceGrantsOnFlip(
  deps: WorkspaceGrantFlipDeps,
  spaceId: string,
  authorityEpoch: number,
  reason: string,
): WorkspaceGrant[] {
  const grantStore: WorkspaceGrantStore | undefined = deps.workspaceGrantStore;
  if (!grantStore || !grantStore.hasSchema()) return [];
  const activeGrants = grantStore.listGrants(spaceId, { status: "active" });
  const revoked: WorkspaceGrant[] = [];
  for (const grant of activeGrants) {
    const res = grantStore.revokeGrant({
      spaceId,
      grantId: grant.id,
      authorityEpoch,
      reason,
      onRevokeInTx: ({ grant: g }) => {
        const cellIds = findLegacyTrustCellIdsWithinMountRoot(deps.trustCellStore, g.spaceId, g.canonicalMountRoot);
        if (cellIds.length === 0) return [];
        return deps.trustCellStore
          .revokeCellsByIds({ spaceId: g.spaceId, cellIds, authorityEpoch, reason, inExistingTx: true })
          .map((c) => c.id);
      },
    });
    if (res?.changed) {
      if (res.event) deps.store.emitEvent(res.event);
      revoked.push(res.grant);
    }
  }
  return revoked;
}

function makeGrantClarification(
  summary: string,
  reason: string,
  availableMountRoots?: readonly string[],
): S2ConfirmationToolResult {
  return {
    suspended: false,
    fiberId: null,
    summary,
    needsClarification: true,
    reason,
    ...(availableMountRoots ? { availableMountRoots } : {}),
  };
}

function resolveExactCanonicalMountRoot(params: {
  deps: Pick<RouteStorageCoreDeps, "dataDir" | "kernel" | "store"> & Pick<AuthSecurityDeps, "kekManager">;
  spaceId: string;
  targetPath: string;
}):
  | { ok: true; canonicalMountRoot: string; canonicalMounts: string[] }
  | { ok: false; reason: string; canonicalMounts?: string[] } {
  const liveSpace = params.deps.store.getSpace(params.spaceId);
  if (!liveSpace || liveSpace.mountedFolders.length === 0) {
    return { ok: false, reason: "no_mounted_folders" };
  }
  let guard: PathGuard;
  try {
    guard = new PathGuard({
      mountedFolders: liveSpace.mountedFolders,
      secretsDir: params.deps.kekManager.secretsDir,
      preimageDir: path.join(params.deps.dataDir, "preimages"),
      kernelDir: params.deps.kernel.dir,
    });
  } catch {
    return { ok: false, reason: "invalid_mounted_folders" };
  }
  const canonicalMounts = guard.getCanonicalMounts();
  if (canonicalMounts.length === 0) {
    return { ok: false, reason: "no_mounted_folders" };
  }
  try {
    const resolved = guard.resolveAndValidate(params.targetPath, { allowMountRoot: true });
    if (resolved.canonicalTarget !== resolved.mount.canonical || !canonicalMounts.includes(resolved.canonicalTarget)) {
      return { ok: false, reason: "target_not_exact_mount_root", canonicalMounts };
    }
    return { ok: true, canonicalMountRoot: resolved.canonicalTarget, canonicalMounts };
  } catch {
    return { ok: false, reason: "invalid_entrustment_target_path", canonicalMounts };
  }
}

/**
 * Cohesive S3 C2 (entrust) and C3 (revoke) confirmation proposal handler for `request_confirmation`.
 * Purely derives server-owned proposals and suspends a Ring-0 confirmation fiber (zero direct grant mutations).
 */
export function proposeDirectoryGrantOrRevokeConfirmation(params: {
  deps: RouteSafeDaemonDeps;
  space: Space;
  bot: Bot | null | undefined;
  actorId: string;
  runId: string | null;
  sagaBackend: S2BatchSagaBackend;
  args: S2RequestConfirmationArgs;
  onBeforeMutatingEffect?: (effectRef: string) => void;
}): S2ConfirmationToolResult {
  const { deps, space, bot, actorId, runId, sagaBackend, args } = params;
  if (args.proposeDirectoryGrant === true && args.proposeDirectoryRevoke === true) {
    return makeGrantClarification(args.summary, "conflicting_grant_proposal_flags");
  }
  const ts = deps.nowMs();
  const baseEligible =
    deps.authorizationMode === "explicit_default_b" &&
    sagaBackend.isExplicitDefaultBEligible?.() === true &&
    !deps.kernel.isClockTrapped();

  const suspendConfirmationFiber = (opts: {
    epoch: number;
    mandateFingerprint: string;
    targetMountRoot: string;
    grantId?: string;
    grantVersion?: number;
    grantProposal?: S2SuspendedFiberState["grantProposal"];
    grantRevokeProposal?: S2SuspendedFiberState["grantRevokeProposal"];
  }): string => {
    const fiberId = `fib_s2_${crypto.randomBytes(8).toString("hex")}`;
    params.onBeforeMutatingEffect?.(`fiber:${fiberId}`);
    deps.kernel.suspendFiber(fiberId, 1, S2_CONFIRM_PROGRAM_HASH);
    const fiberState: S2SuspendedFiberState = S2SuspendedFiberStateSchema.parse({
      version: 1,
      fiberId,
      generation: 1,
      programHash: S2_CONFIRM_PROGRAM_HASH,
      spaceId: space.id,
      compartmentId: space.compartmentId,
      kind: "confirmation",
      batchId: null,
      summary: args.summary,
      unifiedDiffs: [],
      authorityEpoch: opts.epoch,
      mandateFingerprint: opts.mandateFingerprint,
      status: "suspended",
      explicitOnceEligible: true,
      ...(opts.grantId !== undefined ? { grantId: opts.grantId } : {}),
      ...(opts.grantVersion !== undefined ? { grantVersion: opts.grantVersion } : {}),
      ...(opts.grantProposal !== undefined ? { grantProposal: opts.grantProposal } : {}),
      ...(opts.grantRevokeProposal !== undefined ? { grantRevokeProposal: opts.grantRevokeProposal } : {}),
      targetMountRoot: opts.targetMountRoot,
      ownership: { ownerSpaceId: space.id, ownerBotId: bot?.id ?? null, runId },
      createdAtMs: ts,
      updatedAtMs: ts,
    });
    sagaBackend.saveSuspendedFiber(fiberState);
    sagaBackend.emitDaemonEvent?.("s2.fiber_suspended", {
      spaceId: space.id,
      fiberId,
      batchId: null,
      kind: "confirmation",
      summary: args.summary,
    });
    return fiberId;
  };

  if (args.proposeDirectoryGrant === true) {
    if (!baseEligible) return makeGrantClarification(args.summary, "standing_grant_not_eligible");
    const termRes = resolveWorkspaceGrantTerm({ requestedTerm: args.requestedTerm, nowMs: ts });
    if (!termRes.ok) return makeGrantClarification(args.summary, termRes.reason);

    let canonicalMountRoot: string;
    if (args.entrustmentTargetPath === undefined) {
      const liveSpace = deps.store.getSpace(space.id);
      if (!liveSpace || liveSpace.mountedFolders.length === 0) {
        return makeGrantClarification(args.summary, "no_mounted_folders");
      }
      let canonicalMounts: string[];
      try {
        canonicalMounts = new PathGuard({
          mountedFolders: liveSpace.mountedFolders,
          secretsDir: deps.kekManager.secretsDir,
          preimageDir: path.join(deps.dataDir, "preimages"),
          kernelDir: deps.kernel.dir,
        }).getCanonicalMounts();
      } catch {
        return makeGrantClarification(args.summary, "invalid_mounted_folders");
      }
      if (canonicalMounts.length === 0) return makeGrantClarification(args.summary, "no_mounted_folders");
      if (canonicalMounts.length !== 1) {
        return makeGrantClarification(args.summary, "ambiguous_mount_root", canonicalMounts);
      }
      canonicalMountRoot = canonicalMounts[0]!;
    } else {
      const resolved = resolveExactCanonicalMountRoot({ deps, spaceId: space.id, targetPath: args.entrustmentTargetPath });
      if (!resolved.ok) return makeGrantClarification(args.summary, resolved.reason, resolved.canonicalMounts);
      canonicalMountRoot = resolved.canonicalMountRoot;
    }

    const epoch = deps.kernel.getAuthorityEpoch();
    const mandateFingerprint = computeSpaceMandateFingerprint(deps.store, space.id);
    const proposalBase = {
      spaceId: space.id,
      ownerActorId: actorId,
      actorScope: WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE,
      actionClass: WORKSPACE_GRANT_FILES_PATCH_BATCH_ACTION_CLASS,
      effectClass: WORKSPACE_GRANT_EFFECT_CLASS,
      canonicalMountRoot,
      authorityEpoch: epoch,
      mandateFingerprint,
      term: termRes.term,
    };
    const grantProposal = WorkspaceGrantProposalSchema.parse({
      ...proposalBase,
      proposalDigestSha256: computeWorkspaceGrantProposalDigest(proposalBase),
    });
    const fiberId = suspendConfirmationFiber({ epoch, mandateFingerprint, targetMountRoot: canonicalMountRoot, grantProposal });
    return { suspended: true, fiberId, summary: args.summary, grantProposal };
  }

  // S3 C3: natural-language directory grant revocation proposal (zero direct DB revocation or run abort).
  if (!baseEligible || !deps.workspaceGrantStore?.hasSchema()) {
    return makeGrantClarification(args.summary, "standing_grant_not_eligible");
  }
  const activeGrants = deps.workspaceGrantStore
    .listGrants(space.id, { activeOnly: true })
    .filter(
      (g) =>
        g.ownerActorId === actorId &&
        g.actorScope === WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE &&
        g.actionClass === WORKSPACE_GRANT_FILES_PATCH_BATCH_ACTION_CLASS &&
        g.effectClass === WORKSPACE_GRANT_EFFECT_CLASS,
    );
  if (activeGrants.length === 0) return makeGrantClarification(args.summary, "no_active_directory_grant");

  const availableMountRoots = activeGrants.map((g) => g.canonicalMountRoot);
  let targetGrant = activeGrants[0]!;
  if (args.entrustmentTargetPath === undefined) {
    if (activeGrants.length !== 1) {
      return makeGrantClarification(args.summary, "ambiguous_active_grant", availableMountRoots);
    }
  } else {
    const resolved = resolveExactCanonicalMountRoot({ deps, spaceId: space.id, targetPath: args.entrustmentTargetPath });
    if (!resolved.ok) return makeGrantClarification(args.summary, resolved.reason, availableMountRoots);
    const matched = activeGrants.find((g) => g.canonicalMountRoot === resolved.canonicalMountRoot);
    if (!matched) return makeGrantClarification(args.summary, "no_matching_active_grant", availableMountRoots);
    targetGrant = matched;
  }

  const epoch = deps.kernel.getAuthorityEpoch();
  const mandateFingerprint = computeSpaceMandateFingerprint(deps.store, space.id);
  const proposalBase = {
    spaceId: space.id,
    ownerActorId: actorId,
    actorScope: WORKSPACE_GRANT_MAIN_AGENT_ACTOR_SCOPE,
    actionClass: WORKSPACE_GRANT_FILES_PATCH_BATCH_ACTION_CLASS,
    effectClass: WORKSPACE_GRANT_EFFECT_CLASS,
    grantId: targetGrant.id,
    expectedGrantVersion: targetGrant.grantVersion,
    canonicalMountRoot: targetGrant.canonicalMountRoot,
    term: targetGrant.term,
    authorityEpoch: epoch,
    mandateFingerprint,
  };
  const grantRevokeProposal = WorkspaceGrantRevokeProposalSchema.parse({
    ...proposalBase,
    proposalDigestSha256: computeWorkspaceGrantRevokeProposalDigest(proposalBase),
  });
  const fiberId = suspendConfirmationFiber({
    epoch,
    mandateFingerprint,
    targetMountRoot: targetGrant.canonicalMountRoot,
    grantId: targetGrant.id,
    grantVersion: targetGrant.grantVersion,
    grantRevokeProposal,
  });
  return { suspended: true, fiberId, summary: args.summary, grantRevokeProposal };
}
