import path from "node:path";
import type { Hono } from "hono";
import { z } from "zod";
import { IdSchema, TrustCellEnvelopeSchema, VerifyHintSchema } from "../../../../packages/contracts/src/index.ts";
import { PlainFolderPort } from "../../../../packages/ports/src/fs/index.ts";
import { parseJsonBody, resolveAuthorizedSpaceId } from "./helpers.ts";
import {
  deriveVerifiedRouteActor,
  toPersistedActorPayload,
  type PersistedVerifiedActorPayload,
} from "./notes.ts";
import type {
  AuthSecurityDeps,
  CognitionRuntimeDeps,
  DaemonVariables,
  RouteMemoryWikiDeps,
  RouteStorageCoreDeps,
} from "../types.ts";

type FileRouteDeps = Pick<RouteStorageCoreDeps, "kernel" | "store" | "nowMs"> &
  Partial<Pick<RouteStorageCoreDeps, "dataDir" | "envelopeStore">> &
  Pick<AuthSecurityDeps, "kekManager"> &
  Partial<Pick<AuthSecurityDeps, "leakFirewall" | "getLeakFirewallForAuth" | "getLeakFirewallForSpace" | "getScannerForSpace">> &
  Pick<RouteMemoryWikiDeps, "memoryStore"> &
  Pick<CognitionRuntimeDeps, "trustCellStore" | "pendingTrustEffectMeta">;
import { ensureMountedFsBaselineSnapshot } from "../services/space-activity-fs-sync.ts";
import {
  computeSpaceMandateFingerprint,
  evaluateFileWriteTrustGate,
  recordFileUndoTrustOverturn,
  resolveFileWriteTrustActor,
} from "../services/trust-cells.ts";
import { capturePreChangeFile, recordFileMutationContractDrift } from "../services/workstream-contracts.ts";

const WriteFileBodySchema = z
  .object({
    path: z.string().min(1).max(4096),
    content: z.string().max(16 * 1024 * 1024),
    effectId: IdSchema.optional(),
    createParents: z.boolean().default(true),
    requireApproval: z.boolean().default(false),
    declaredClass: z.enum(["reversible", "irreversible"]).optional(),
    confirm: z.boolean().default(false),
    actorScope: z.string().trim().min(1).max(160).optional(),
    botId: IdSchema.optional(),
    trustEnvelope: TrustCellEnvelopeSchema.partial().optional(),
    requiredConfirmations: z.number().int().min(3).max(20).optional(),
    sourceWorkstreamId: IdSchema.optional(),
    verifyHint: VerifyHintSchema.nullable().optional(),
  })
  .strict();

const DispatchFileBodySchema = z
  .object({
    effectId: IdSchema,
    content: z.string().max(16 * 1024 * 1024),
    sourceWorkstreamId: IdSchema.optional(),
    verifyHint: VerifyHintSchema.nullable().optional(),
  })
  .strict();

const UndoFileBodySchema = z
  .object({
    effectId: IdSchema,
    undoEffectId: IdSchema.optional(),
    confirm: z.boolean().default(false),
    sourceWorkstreamId: IdSchema.optional(),
    verifyHint: VerifyHintSchema.nullable().optional(),
  })
  .strict();

const UndoDispatchBodySchema = z
  .object({
    effectId: IdSchema,
    undoEffectId: IdSchema,
    sourceWorkstreamId: IdSchema.optional(),
    verifyHint: VerifyHintSchema.nullable().optional(),
  })
  .strict();

function mapFsErrorToStatus(message: string): { status: 400 | 403 | 404 | 409 | 410 | 503; error: string } {
  if (message.includes("CompartmentShredded")) {
    return { status: 410, error: message };
  }
  if (
    message.includes("KekUnavailable") ||
    message.includes("LeaseExpired") ||
    message.includes("ClockRollbackTrap")
  ) {
    return { status: 503, error: message };
  }
  if (
    message.includes("PathOutsideMount") ||
    message.includes("PathTraversalDenied") ||
    message.includes("SensitivePathDenied") ||
    message.includes("SymlinkEscapeDenied") ||
    message.includes("HardlinkDenied") ||
    message.includes("CrossCompartmentPreimageDenied") ||
    message.includes("CompartmentMismatch") ||
    message.includes("PreimageAuthFailed")
  ) {
    return { status: 403, error: message };
  }
  if (
    message.includes("FileNotFound") ||
    message.includes("EffectNotFound") ||
    message.includes("PreimageNotFound")
  ) {
    return { status: 404, error: message };
  }
  if (
    message.includes("EffectAlreadyUndone") ||
    message.includes("EffectNotUndoable") ||
    message.includes("DuplicatePreimageEffectId") ||
    message.includes("PreimageRaceDetected") ||
    message.includes("TargetPathMismatch") ||
    message.includes("EffectPreimageMismatch") ||
    message.includes("UndoEffectMismatch") ||
    message.includes("UndoConflictParentDeleted") ||
    message.includes("PayloadHashMismatch") ||
    message.includes("MutexBusy")
  ) {
    return { status: 409, error: message };
  }
  return { status: 400, error: message };
}

function validateSourceWorkstream(
  deps: FileRouteDeps,
  spaceId: string,
  sourceWorkstreamId?: string,
): boolean {
  if (!sourceWorkstreamId) return true;
  return deps.store.bots
    .listWorkstreamBindings(spaceId, { includeArchived: true })
    .some((b) => b.id === sourceWorkstreamId);
}

function createPortForSpace(
  deps: FileRouteDeps,
  space: { id: string; compartmentId: string; mountedFolders: string[] },
  opts?: { requireActiveKek?: boolean },
): PlainFolderPort {
  if (opts?.requireActiveKek) {
    // Fail closed with KekUnavailable if the space compartment has been crypto-shredded (even after mounts are tombstoned).
    deps.kernel.getActiveKekBuffer(space.compartmentId);
  }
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

/**
 * Single-authority live Daemon PlainFolderPort routes (`/api/spaces/:id/files/*`).
 * All external CLI subprocesses route 2PC writes, dispatches, and conflict-safe undos here
 * without ever opening a competing second Ring-0 Microkernel handle.
 */
export function registerFileRoutes(
  app: Hono<{ Variables: DaemonVariables }>,
  deps: FileRouteDeps,
): void {
  app.get("/api/spaces/:id/files/list", (c) => {
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    ensureMountedFsBaselineSnapshot(deps, space, c.get("auth"));

    try {
      const port = createPortForSpace(deps, space);
      const dirArg = c.req.query("path") || undefined;
      if (!dirArg && space.mountedFolders.length >= 2) {
        const canonicalMounts = port.getMountedFolders();
        const mounts = canonicalMounts.map((mountPath, idx) => {
          const scanned = port.scanDirBounded(mountPath, { maxEntries: 100 });
          return {
            mountId: `mnt_${idx}`,
            name: path.basename(mountPath) || mountPath,
            path: mountPath,
            entries: scanned.entries,
            truncated: scanned.truncated,
          };
        });
        return c.json({
          spaceId: space.id,
          dirPath: null,
          entries: [],
          multiMount: true,
          mounts,
        });
      }
      const listed = port.listDir(dirArg);
      return c.json({ spaceId: space.id, ...listed });
    } catch (err) {
      const mapped = mapFsErrorToStatus(err instanceof Error ? err.message : "ListDirFailed");
      return c.json({ error: mapped.error }, mapped.status);
    }
  });

  app.get("/api/spaces/:id/files/read", (c) => {
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(c.get("auth"), spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    ensureMountedFsBaselineSnapshot(deps, space, c.get("auth"));

    const targetPath = c.req.query("path");
    if (!targetPath) return c.json({ error: "MissingQueryPath: query parameter 'path' is required" }, 400);

    try {
      const port = createPortForSpace(deps, space);
      const res = port.readFile(targetPath);
      return c.json({
        spaceId: space.id,
        path: res.path,
        sha256: res.sha256,
        sizeBytes: res.sizeBytes,
        content: res.text,
      });
    } catch (err) {
      const mapped = mapFsErrorToStatus(err instanceof Error ? err.message : "ReadFileFailed");
      return c.json({ error: mapped.error }, mapped.status);
    }
  });

  app.post("/api/spaces/:id/files/write", async (c) => {
    const auth = c.get("auth");
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    ensureMountedFsBaselineSnapshot(deps, space, c.get("auth"));

    const parsed = await parseJsonBody(c.req.raw, WriteFileBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    if (parsed.data.confirm && !auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: human confirmation requires human authority" }, 403);
    }
    if (!validateSourceWorkstream(deps, space.id, parsed.data.sourceWorkstreamId)) {
      return c.json({ error: `WorkstreamNotFound: '${parsed.data.sourceWorkstreamId}'` }, 404);
    }

    try {
      ensureMountedFsBaselineSnapshot(deps, space, auth);
      const callerActorMeta = deriveVerifiedRouteActor(auth);
      let writeActorPayload: PersistedVerifiedActorPayload = toPersistedActorPayload(callerActorMeta);
      const port = createPortForSpace(deps, space, { requireActiveKek: true });
      const preSnapshot = capturePreChangeFile(port, parsed.data.path);
      const requestedClass = parsed.data.requireApproval
        ? "irreversible"
        : (parsed.data.declaredClass ?? "reversible");
      const authorizedByHuman = auth.isHuman === true && parsed.data.confirm === true;
      const shouldGateTrustCell = !auth.isHuman || Boolean(parsed.data.actorScope) || Boolean(parsed.data.botId);

      let trustCellInfo: Record<string, unknown> | undefined;
      let effectiveDeclaredClass: "reversible" | "irreversible" = requestedClass;
      let autoExecutedCellId: string | null = null;
      let gateRes: ReturnType<typeof evaluateFileWriteTrustGate> | null = null;
      const contentBytes = Buffer.byteLength(parsed.data.content, "utf8");

      if (shouldGateTrustCell) {
        const actorRes = resolveFileWriteTrustActor({
          deps,
          auth,
          spaceId: space.id,
          actorScope: parsed.data.actorScope,
          botId: parsed.data.botId,
          trustEnvelope: parsed.data.trustEnvelope,
          requiredConfirmations: parsed.data.requiredConfirmations,
        });
        if (!actorRes.ok) return c.json({ error: actorRes.error }, actorRes.status);
        if (actorRes.botId) {
          writeActorPayload = {
            actorKind: "assistant",
            actorId: `bot:${actorRes.botId}`,
            actorCertainty: "verified",
            botId: actorRes.botId,
            initiatedByActorId: auth.isHuman === true ? callerActorMeta.actorId : null,
          };
        } else if (actorRes.actorScope && !actorRes.actorScope.startsWith("human:")) {
          const cleanScope = actorRes.actorScope.replace(/^(?:agent:)+/, "").trim() || "unknown";
          const normScope =
            cleanScope.startsWith("silan:") || cleanScope.startsWith("bot:")
              ? cleanScope
              : `agent:${cleanScope}`;
          writeActorPayload = {
            actorKind: "assistant",
            actorId: normScope,
            actorCertainty: "verified",
            botId: normScope.startsWith("bot:") ? normScope.slice(4) || null : null,
            initiatedByActorId: auth.isHuman === true ? callerActorMeta.actorId : null,
          };
        }
        const canonicalTarget = port.resolveSafePath(parsed.data.path);
        gateRes = evaluateFileWriteTrustGate({
          deps,
          space,
          actorScope: actorRes.actorScope,
          botId: actorRes.botId,
          botCompartmentId: actorRes.botCompartmentId,
          declaredClass: requestedClass,
          canonicalTargetPath: canonicalTarget,
          bytesChanged: contentBytes,
          envelope: auth.isHuman ? parsed.data.trustEnvelope : undefined,
          requiredConfirmations: auth.isHuman ? parsed.data.requiredConfirmations : undefined,
        });
        if (gateRes.decision === "AUTO_EXECUTE" && gateRes.cell) {
          effectiveDeclaredClass = "reversible";
          autoExecutedCellId = gateRes.cell.id;
        } else if (!authorizedByHuman) {
          // Force Ring-0 Prepared pause for human confirmation
          effectiveDeclaredClass = "irreversible";
        }
        trustCellInfo = {
          decision: gateRes.decision,
          eligible: gateRes.eligible,
          reason: gateRes.reason,
          ...(gateRes.detail ? { detail: gateRes.detail } : {}),
          cellId: gateRes.cell?.id ?? null,
          state: gateRes.cell?.state ?? null,
        };
      }

      const res = port.writeFile(parsed.data.path, parsed.data.content, {
        effectId: parsed.data.effectId,
        createParents: parsed.data.createParents,
        declaredClass: effectiveDeclaredClass,
        authorizedByHuman,
      });
      const epoch = deps.kernel.getAuthorityEpoch();
      if (gateRes && res.state === "Prepared" && gateRes.eligible && gateRes.reason !== "drift_revoked") {
        deps.pendingTrustEffectMeta.set(res.effectId, gateRes.pendingMeta);
      } else if (autoExecutedCellId && res.state === "Confirmed") {
        const updatedCell = deps.trustCellStore.recordAutoExec(
          autoExecutedCellId,
          { bytesChanged: contentBytes, filesCount: 1, costUsd: 0, opsInWindow: 1 },
          epoch,
        );
        trustCellInfo = { ...trustCellInfo, cellId: updatedCell.id, state: updatedCell.state, opsInWindow: updatedCell.opsInWindow };
        deps.store.emitEvent({
          type: "trust_cell.auto_executed",
          spaceId: space.id,
          entityId: updatedCell.id,
          authorityEpoch: epoch,
          payload: {
            cellId: updatedCell.id,
            effectId: res.effectId,
            targetPath: res.targetPath,
            bytesChanged: contentBytes,
            freezeAction: `/api/trust-cells/${updatedCell.id}/freeze`,
          },
        });
      } else if (gateRes && gateRes.eligible && authorizedByHuman && res.state === "Confirmed" && gateRes.reason !== "drift_revoked") {
        const confirmedCell = deps.trustCellStore.recordHumanConfirm({
          ...gateRes.pendingMeta,
          effectClass: "reversible",
          authorityEpoch: epoch,
          mandateFingerprint: computeSpaceMandateFingerprint(deps.store, space.id),
          metrics: { bytesChanged: contentBytes, filesCount: 1, costUsd: 0, opsInWindow: 1 },
        });
        trustCellInfo = {
          ...trustCellInfo,
          cellId: confirmedCell.id,
          state: confirmedCell.state,
          consecutiveConfirmations: confirmedCell.consecutiveConfirmations,
          requiredConfirmations: confirmedCell.requiredConfirmations,
        };
      }
      deps.store.emitEvent({
        type: res.state === "Prepared" ? "effect.prepared" : "effect.dispatched",
        spaceId: space.id,
        entityId: res.effectId,
        authorityEpoch: epoch,
        payload: {
          state: res.state,
          effectiveClass: res.effectiveClass,
          pendingApproval: res.pendingApproval,
          outcomeDetail: res.outcomeDetail ?? null,
          ...writeActorPayload,
        },
      });
      if (res.state === "Confirmed") {
        recordFileMutationContractDrift({
          contractsStore: deps.store.contracts,
          spaceId: space.id,
          authorityEpoch: epoch,
          port,
          targetPath: res.targetPath,
          preSnapshot,
          writtenContent: {
            text: parsed.data.content,
            sha256: res.postHash,
            sizeBytes: contentBytes,
          },
          originalExisted: res.originalExisted,
          sourceWorkstreamId: parsed.data.sourceWorkstreamId ?? null,
          verifyHint: parsed.data.verifyHint ?? null,
        });
      }
      return c.json(trustCellInfo ? { ...res, trustCell: trustCellInfo } : res);
    } catch (err) {
      const mapped = mapFsErrorToStatus(err instanceof Error ? err.message : "WriteFileFailed");
      return c.json({ error: mapped.error }, mapped.status);
    }
  });

  app.post("/api/spaces/:id/files/dispatch", async (c) => {
    const auth = c.get("auth");
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    ensureMountedFsBaselineSnapshot(deps, space, c.get("auth"));

    const parsed = await parseJsonBody(c.req.raw, DispatchFileBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    if (!validateSourceWorkstream(deps, space.id, parsed.data.sourceWorkstreamId)) {
      return c.json({ error: `WorkstreamNotFound: '${parsed.data.sourceWorkstreamId}'` }, 404);
    }

    try {
      ensureMountedFsBaselineSnapshot(deps, space, auth);
      const callerActorMeta = deriveVerifiedRouteActor(auth);
      let writeActorPayload: PersistedVerifiedActorPayload = toPersistedActorPayload(callerActorMeta);
      const port = createPortForSpace(deps, space, { requireActiveKek: true });
      const preparedEffect = deps.kernel.getEffect(parsed.data.effectId);
      const preTarget =
        preparedEffect && preparedEffect.sink_id === "local_fs" && typeof preparedEffect.target_path === "string"
          ? preparedEffect.target_path
          : null;
      const preSnapshot = capturePreChangeFile(port, preTarget);
      const res = port.dispatchPreparedWrite(parsed.data.effectId, parsed.data.content);
      const epoch = deps.kernel.getAuthorityEpoch();
      const pendingMeta = deps.pendingTrustEffectMeta.get(parsed.data.effectId);
      deps.pendingTrustEffectMeta.delete(parsed.data.effectId);
      let trustCellInfo: Record<string, unknown> | undefined;
      if (pendingMeta && res.state === "Confirmed") {
        const confirmedCell = deps.trustCellStore.recordHumanConfirm({
          ...pendingMeta,
          effectClass: "reversible",
          authorityEpoch: epoch,
          mandateFingerprint: computeSpaceMandateFingerprint(deps.store, space.id),
          metrics: { bytesChanged: pendingMeta.bytesChanged, filesCount: pendingMeta.filesCount, costUsd: 0, opsInWindow: 1 },
        });
        trustCellInfo = {
          cellId: confirmedCell.id,
          state: confirmedCell.state,
          consecutiveConfirmations: confirmedCell.consecutiveConfirmations,
          requiredConfirmations: confirmedCell.requiredConfirmations,
        };
      }
      const actorPayload = toPersistedActorPayload(deriveVerifiedRouteActor(auth));
      deps.store.emitEvent({
        type: "effect.dispatched",
        spaceId: space.id,
        entityId: res.effectId,
        authorityEpoch: epoch,
        payload: { state: res.state, outcomeDetail: res.outcomeDetail ?? null, ...actorPayload },
      });
      if (res.state === "Confirmed") {
        recordFileMutationContractDrift({
          contractsStore: deps.store.contracts,
          spaceId: space.id,
          authorityEpoch: epoch,
          port,
          targetPath: res.targetPath,
          preSnapshot,
          writtenContent: {
            text: parsed.data.content,
            sha256: res.postHash,
            sizeBytes: Buffer.byteLength(parsed.data.content, "utf8"),
          },
          originalExisted: res.originalExisted,
          sourceWorkstreamId: parsed.data.sourceWorkstreamId ?? null,
          verifyHint: parsed.data.verifyHint ?? null,
        });
      }
      return c.json(trustCellInfo ? { ...res, trustCell: trustCellInfo } : res);
    } catch (err) {
      const mapped = mapFsErrorToStatus(err instanceof Error ? err.message : "DispatchWriteFailed");
      return c.json({ error: mapped.error }, mapped.status);
    }
  });

  app.post("/api/spaces/:id/files/undo", async (c) => {
    const auth = c.get("auth");
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    ensureMountedFsBaselineSnapshot(deps, space, c.get("auth"));

    const parsed = await parseJsonBody(c.req.raw, UndoFileBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    if (parsed.data.confirm && !auth.isHuman) {
      return c.json({ error: "SovereignGateDenied: human confirmation requires human authority" }, 403);
    }
    if (!validateSourceWorkstream(deps, space.id, parsed.data.sourceWorkstreamId)) {
      return c.json({ error: `WorkstreamNotFound: '${parsed.data.sourceWorkstreamId}'` }, 404);
    }

    try {
      ensureMountedFsBaselineSnapshot(deps, space, auth);
      const callerActorMeta = deriveVerifiedRouteActor(auth);
      let writeActorPayload: PersistedVerifiedActorPayload = toPersistedActorPayload(callerActorMeta);
      const port = createPortForSpace(deps, space, { requireActiveKek: true });
      const origEffect = deps.kernel.getEffect(parsed.data.effectId);
      const preTarget =
        origEffect && origEffect.sink_id === "local_fs" && typeof origEffect.target_path === "string"
          ? origEffect.target_path
          : null;
      const preSnapshot = capturePreChangeFile(port, preTarget);
      const authorizedByHuman = auth.isHuman === true && parsed.data.confirm === true;
      const res = port.undoFileEffect(parsed.data.effectId, {
        undoEffectId: parsed.data.undoEffectId,
        authorizedByHuman,
      });
      const epoch = deps.kernel.getAuthorityEpoch();
      const actorPayload = toPersistedActorPayload(deriveVerifiedRouteActor(auth));
      if (res.status === "PendingApproval") {
        deps.store.emitEvent({
          type: "effect.prepared",
          spaceId: space.id,
          entityId: res.undoEffectId,
          authorityEpoch: epoch,
          payload: { state: res.state, effectiveClass: res.effectiveClass, originalEffectId: res.effectId, ...actorPayload },
        });
      } else if (res.status === "ConflictPreservedUserEdit") {
        recordFileUndoTrustOverturn(deps, space.id, res.targetPath);
      } else if (res.status === "Undone") {
        recordFileUndoTrustOverturn(deps, space.id, res.targetPath);
        deps.store.emitEvent({
          type: "effect.dispatched",
          spaceId: space.id,
          entityId: res.undoEffectId,
          authorityEpoch: epoch,
          payload: { status: res.status, restoredAction: res.restoredAction, originalEffectId: res.effectId, ...actorPayload },
        });
        recordFileMutationContractDrift({
          contractsStore: deps.store.contracts,
          spaceId: space.id,
          authorityEpoch: epoch,
          port,
          targetPath: res.targetPath,
          preSnapshot,
          wasDeleted: res.restoredAction === "deleted_created_file",
          sourceWorkstreamId: parsed.data.sourceWorkstreamId ?? null,
          verifyHint: parsed.data.verifyHint ?? null,
        });
      }
      return c.json(res);
    } catch (err) {
      const mapped = mapFsErrorToStatus(err instanceof Error ? err.message : "UndoFileFailed");
      return c.json({ error: mapped.error }, mapped.status);
    }
  });

  app.post("/api/spaces/:id/files/undo-dispatch", async (c) => {
    const auth = c.get("auth");
    const spaceId = c.req.param("id");
    const scope = resolveAuthorizedSpaceId(auth, spaceId);
    if (!scope.ok) return c.json({ error: scope.error }, scope.status);
    const space = deps.store.getSpace(spaceId);
    if (!space) return c.json({ error: "SpaceNotFound" }, 404);
    ensureMountedFsBaselineSnapshot(deps, space, c.get("auth"));

    const parsed = await parseJsonBody(c.req.raw, UndoDispatchBodySchema);
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    if (!validateSourceWorkstream(deps, space.id, parsed.data.sourceWorkstreamId)) {
      return c.json({ error: `WorkstreamNotFound: '${parsed.data.sourceWorkstreamId}'` }, 404);
    }

    try {
      ensureMountedFsBaselineSnapshot(deps, space, auth);
      const callerActorMeta = deriveVerifiedRouteActor(auth);
      let writeActorPayload: PersistedVerifiedActorPayload = toPersistedActorPayload(callerActorMeta);
      const port = createPortForSpace(deps, space, { requireActiveKek: true });
      const origEffect = deps.kernel.getEffect(parsed.data.effectId);
      const preTarget =
        origEffect && origEffect.sink_id === "local_fs" && typeof origEffect.target_path === "string"
          ? origEffect.target_path
          : null;
      const preSnapshot = capturePreChangeFile(port, preTarget);
      const res = port.dispatchPreparedUndo(parsed.data.effectId, parsed.data.undoEffectId);
      const epoch = deps.kernel.getAuthorityEpoch();
      const actorPayload = toPersistedActorPayload(deriveVerifiedRouteActor(auth));
      deps.store.emitEvent({
        type: "effect.dispatched",
        spaceId: space.id,
        entityId: parsed.data.undoEffectId,
        authorityEpoch: epoch,
        payload: { status: res.status, originalEffectId: parsed.data.effectId, ...actorPayload },
      });
      if (res.status === "ConflictPreservedUserEdit") {
        recordFileUndoTrustOverturn(deps, space.id, res.targetPath);
      } else if (res.status === "Undone") {
        recordFileUndoTrustOverturn(deps, space.id, res.targetPath);
        recordFileMutationContractDrift({
          contractsStore: deps.store.contracts,
          spaceId: space.id,
          authorityEpoch: epoch,
          port,
          targetPath: res.targetPath,
          preSnapshot,
          wasDeleted: res.restoredAction === "deleted_created_file",
          sourceWorkstreamId: parsed.data.sourceWorkstreamId ?? null,
          verifyHint: parsed.data.verifyHint ?? null,
        });
      }
      return c.json(res);
    } catch (err) {
      const mapped = mapFsErrorToStatus(err instanceof Error ? err.message : "DispatchUndoFailed");
      return c.json({ error: mapped.error }, mapped.status);
    }
  });
}
