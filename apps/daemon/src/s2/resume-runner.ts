import { createBuiltinS2ToolRegistry, normalizeStaleReason, resumeSuspendedBatchCoEdit, S2MessageQueue, type S2HistoryMessage, type S2ToolDescriptor, type S2ToolRegistry } from "../../../../packages/cognition/src/index.ts";
import { DEFAULT_BOT_CAP_PRESET, S2_HARD_KERNEL_CEILINGS, attenuateBotCapPreset, type Bot, type BotCapPreset, type S2ResumeSnapshot, type S2SuspendedFiberState, type Space, type WorkspaceGrantDecision, type WorkspaceGrantRef, type WorkspaceGrantRevokeOutcome } from "../../../../packages/contracts/src/index.ts";
import type { Right } from "../../../../packages/kernel/src/index.ts";
import { redactOutboundWireText, redactOutboundWireUnknown, type ExecutorEvent, type ExecutorStepRequest } from "../../../../packages/ports/src/executor/index.ts";
import { McpPortError } from "../../../../packages/ports/src/mcp/index.ts";
import type { ModelStreamEvent } from "../../../../packages/ports/src/model/index.ts";
import type { OutputRedactor } from "../../../../packages/secrets/src/index.ts";
import { deriveActorId, isUnrestrictedHuman } from "../routes/helpers.ts";
import { computeSpaceMandateFingerprint } from "../services/trust-cells.ts";
import { revokeWorkspaceGrantThreeStep } from "../services/workspace-grants.ts";
import { isBotCompartmentShredded, isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { createLinkedTurnAbort, resolveMemoryReadAccess } from "../runtime/bot-turn.ts";
import {
  DetachedEffectSummaryCollector,
  resolveDetachedStopReason,
  trackDetachedRunPromise,
} from "../runtime/detached-runs.ts";
import type { DetachedAttemptStatus, DetachedAttemptStopReason } from "../stores/attempts.ts";
import { buildTurnRedactor, getCallerSpaceScanner, resolveProviderApiKey } from "../runtime/tools.ts";
import { discoverSpaceMcpS2Tools, resolveSafeMcpConnectorDisplayId } from "./mcp-plugin.ts";
import { buildExplicitDirectoryGrantGuidelines, buildRuntimeS2RunConfig } from "./space-instructions.ts";
import { createS2BatchSagaBackend, createS2ToolBackend, mintSpaceS2Cap, withSpaceBatchMutex } from "./tool-backend.ts";
import { consumeS2ResumeSnapshot, deleteS2ResumeSnapshot, isPersistedOriginExcluded, scrubAndRepairPersistedHistory } from "./trajectory-store.ts";
import { collectShreddedExclusions, persistS2TurnOutcome } from "./turn-persistence.ts";
import { HUMAN_PORT_ID, type DaemonAuthContext, type RouteSafeDaemonDeps } from "../types.ts";

export interface RunS2FiberResumeParams {
  deps: RouteSafeDaemonDeps; auth: DaemonAuthContext; space: Space; fiberId: string; approved: boolean;
  reason?: string; continueRun?: boolean; grantDecision?: WorkspaceGrantDecision; signal?: AbortSignal;
  detachOnDisconnect?: boolean;
  stream?: boolean;
  onPhase1Settled?: (payload: Record<string, unknown>) => void;
  onDetachedReady?: (ctx: {
    runId: string;
    attemptId: string;
    turnId: string;
    conversationId: string;
    detachObserver: () => void;
    completion: Promise<RunS2FiberResumeOutcome>;
  }) => void;
  onExecutorEvent?: (ev: ExecutorEvent) => void; onModelStreamEvent?: (ev: ModelStreamEvent) => void;
}
export interface RunS2FiberResumeOutcome { readonly httpStatus: 200 | 202 | 400 | 403 | 404 | 409 | 410 | 422; readonly body: Record<string, unknown>; }

function mapResumeError(err: unknown, authRed?: OutputRedactor, outRed?: OutputRedactor): RunS2FiberResumeOutcome {
  if (err instanceof McpPortError) {
    const httpStatus = (err.status === 403 || err.status === 404 || err.status === 409 ? err.status : 400) as 400 | 403 | 404 | 409;
    return { httpStatus, body: { error: err.code, message: redactOutboundWireText(err.message, authRed, outRed) } };
  }
  const msg = redactOutboundWireText(err instanceof Error ? err.message : String(err), authRed, outRed);
  const httpStatus: RunS2FiberResumeOutcome["httpStatus"] = msg.includes("CompartmentShredded") ? 410
    : msg.includes("SecretLeakBlocked") ? 422
    : msg.includes("NotFound") ? 404
    : /(CapCeilingDenied|SovereignGateDenied|PathOutsideMount|PathTraversal|SymlinkEscape|HumanBlockProtected)/.test(msg) ? 403
    : /(PreStateMismatch|NoteRevisionConflict|RevisionConflict|FiberAlreadySettled|BatchManifestNotStaged|BatchNotUndoable|StaleRunBasis|SpaceArchived|GrantProposalDigestMismatch|GrantProposalExpired|GrantProposalScopeMismatch|GrantMountRootNotMounted|GrantSupersededByReentrust|ActiveGrantAlreadyExists|DuplicateSourceFiberConflict)/.test(msg) ? 409
    : 400;
  return { httpStatus, body: { error: msg } };
}

function safeDeleteSnapshot(dataDir: string, compartmentId: string, fiberId: string): void {
  try { deleteS2ResumeSnapshot({ dataDir, compartmentId, fiberId }); } catch { /* best-effort */ }
}

function loadSuspendedFiberChecked(
  backend: ReturnType<typeof createS2BatchSagaBackend>,
  spaceId: string,
  fiberId: string,
  authRed?: OutputRedactor,
  outRed?: OutputRedactor,
): { ok: true; fiber: S2SuspendedFiberState } | { ok: false; resp: RunS2FiberResumeOutcome } {
  const fiber = backend.loadSuspendedFiber(fiberId);
  if (!fiber || fiber.spaceId !== spaceId) {
    return { ok: false, resp: backend.isFiberShredded?.(fiberId) ? { httpStatus: 410, body: { error: `CompartmentShredded: originating compartment for fiber '${fiberId}' was crypto-shredded` } } : { httpStatus: 404, body: { error: `SuspendedFiberNotFound: '${fiberId}'` } } };
  }
  if (fiber.status === "stale") {
    const rawReason = normalizeStaleReason(fiber.staleReason) ?? "FiberStale";
    return {
      ok: false,
      resp: {
        httpStatus: 409,
        body: {
          status: "wake_rejected",
          fiberId,
          wakeState: "NeedsReauthorization",
          reason: redactOutboundWireText(rawReason, authRed, outRed),
        },
      },
    };
  }
  if (fiber.status !== "suspended") return { ok: false, resp: { httpStatus: 409, body: { error: `FiberAlreadySettled: '${fiberId}' is '${fiber.status}'` } } };
  return { ok: true, fiber };
}

function pickToolMeta(m: {
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  timestampMs?: number;
  producerBotId?: string | null;
  producerCompartmentId?: string | null;
  contributingBotIds?: readonly string[];
  contributingCompartmentIds?: readonly string[];
  isCurrentTurn?: boolean;
}) {
  return {
    ...(m.toolCallId !== undefined ? { toolCallId: m.toolCallId } : {}),
    ...(m.toolName !== undefined ? { toolName: m.toolName } : {}),
    ...(m.isError !== undefined ? { isError: m.isError } : {}),
    ...(m.timestampMs !== undefined ? { timestampMs: m.timestampMs } : {}),
    ...(m.producerBotId !== undefined ? { producerBotId: m.producerBotId } : {}),
    ...(m.producerCompartmentId !== undefined ? { producerCompartmentId: m.producerCompartmentId } : {}),
    ...(m.contributingBotIds?.length ? { contributingBotIds: [...m.contributingBotIds] } : {}),
    ...(m.contributingCompartmentIds?.length ? { contributingCompartmentIds: [...m.contributingCompartmentIds] } : {}),
    ...(m.isCurrentTurn !== undefined ? { isCurrentTurn: m.isCurrentTurn } : {}),
  };
}

function reconstructResumedHistory(
  snapshot: S2ResumeSnapshot, registry: S2ToolRegistry, settledContent: string, toolResultIsError: boolean, toolsRemoved: readonly string[], nowMs: number,
): S2HistoryMessage[] | null {
  const hasOriginatingCall = snapshot.history.some(
    (m) => m.role === "assistant" && m.toolCalls?.some((tc) => tc.id === snapshot.pendingToolCallId),
  );
  if (!hasOriginatingCall) return null;
  const out: S2HistoryMessage[] = [];
  let replaced = false;
  for (const m of snapshot.history) {
    if (m.role === "toolResult" && m.toolCallId === snapshot.pendingToolCallId) {
      replaced = true;
      out.push({
        role: "toolResult",
        toolCallId: snapshot.pendingToolCallId,
        toolName: m.toolName ?? snapshot.pendingToolName,
        content: settledContent,
        isError: toolResultIsError,
        timestampMs: nowMs,
        producerBotId: m.producerBotId !== undefined ? m.producerBotId : snapshot.botId,
        producerCompartmentId: m.producerCompartmentId !== undefined ? m.producerCompartmentId : snapshot.botCompartmentId,
        isCurrentTurn: true,
      });
      continue;
    }
    const toolsAdded = m.toolsAddedNames?.map((n) => registry.get(n)?.descriptor).filter((d): d is S2ToolDescriptor => Boolean(d));
    out.push({
      role: m.role, content: m.content, ...pickToolMeta(m), ...(m.sections ? { sections: { ...m.sections } } : {}),
      ...(toolsAdded?.length ? { toolsAdded } : {}), ...(m.toolsRemovedNames?.length ? { toolsRemoved: m.toolsRemovedNames.map((name) => ({ name })) } : {}),
      ...(m.toolCalls?.length ? { toolCalls: m.toolCalls.map((tc) => ({ id: tc.id, name: tc.name, arguments: tc.arguments })) } : {}),
    });
  }
  if (!replaced) return null;
  if (toolsRemoved.length > 0) out.push({ role: "system", content: "", toolsRemoved: toolsRemoved.map((name) => ({ name })), timestampMs: nowMs, isCurrentTurn: true });
  return out;
}

export async function executeS2FiberResume(params: RunS2FiberResumeParams): Promise<RunS2FiberResumeOutcome> {
  const { deps, auth, space, fiberId, approved, reason, continueRun, grantDecision, signal } = params;
  const actorId = deriveActorId(auth);
  const now = deps.nowMs ?? (() => Date.now());
  // RT4-W3-B1 / RT5-W3-B1 + A3-1 S3: Keep space-scoped auth/redactor/leakFirewall on execution backends;
  // derive only a read-only boolean `ownerGrantEligible` from original `auth` (never expose raw unrestricted `auth`).
  const activeRedactor = deps.getRedactorForSpace(space.id);
  const spaceScopedAuth: DaemonAuthContext = { ...auth, spaceId: space.id };
  const spaceLeakFirewall = deps.getLeakFirewallForSpace(space.id);
  const ownerGrantEligible =
    deps.authorizationMode === "explicit_default_b" &&
    isUnrestrictedHuman(auth) &&
    actorId !== "human:unknown" &&
    actorId !== "human:anonymous" &&
    space.spaceKind === "personal" &&
    space.status === "active" &&
    space.lifecycleState === "active" &&
    space.archivedAtMs === null;
  const safeReason = reason !== undefined ? redactOutboundWireText(reason, activeRedactor, deps.redactor) : undefined;
  const peekBackend = createS2BatchSagaBackend({ deps, auth: spaceScopedAuth, ownerGrantEligible, space, actorId, runId: null, redactor: activeRedactor, leakFirewall: spaceLeakFirewall });
  const cap = mintSpaceS2Cap({ deps, spaceId: space.id, compartmentId: space.compartmentId, subject: actorId, allowedRights: ["ReadPlain", "Propose", "Commit"], allowFileWrite: true });

  let resumeOutcome: Record<string, unknown>;
  let haltContinuationReason: string | null = null;
  let createdGrantRef: WorkspaceGrantRef | null = null;
  let createdMountRoot: string | null = null;
  let isRevokeFiber = false;
  let revokeOutcomeStatus: WorkspaceGrantRevokeOutcome["status"] | null = null;
  try {
    const peekCheck = loadSuspendedFiberChecked(peekBackend, space.id, fiberId, activeRedactor, deps.redactor);
    if (!peekCheck.ok) {
      if (peekCheck.resp.body.status === "wake_rejected") {
        safeDeleteSnapshot(deps.dataDir, space.compartmentId, fiberId);
      }
      return peekCheck.resp;
    }
    isRevokeFiber = peekCheck.fiber.grantRevokeProposal != null;

    if (peekCheck.fiber.kind === "batch_coedit" || peekCheck.fiber.kind === "confirmation") {
      const outcome = await resumeSuspendedBatchCoEdit({ fiberId, approved, reason: safeReason, grantDecision, backend: peekBackend, kernel: deps.kernel, trustCellStore: deps.trustCellStore, cap, signal });
      if (outcome.status === "wake_rejected") {
        safeDeleteSnapshot(deps.dataDir, space.compartmentId, fiberId);
        return { httpStatus: 409, body: redactOutboundWireUnknown(outcome, activeRedactor, deps.redactor) as Record<string, unknown> };
      }
      let publicOutcome: Record<string, unknown>;
      if ("pendingRevokeProposal" in outcome && outcome.pendingRevokeProposal) {
        const { pendingRevokeProposal, ...rest } = outcome;
        let grantRevokeOutcome: WorkspaceGrantRevokeOutcome;
        try {
          const revokeRes = await revokeWorkspaceGrantThreeStep({
            deps,
            space,
            grantId: pendingRevokeProposal.grantId,
            reason: safeReason && safeReason.trim().length > 0 ? safeReason : "user_revoked_in_chat",
          });
          if (revokeRes?.changed) {
            grantRevokeOutcome = {
              status: "revoked",
              grantId: revokeRes.grant.id,
              grantVersion: revokeRes.grant.grantVersion,
              canonicalMountRoot: revokeRes.grant.canonicalMountRoot,
              abortedRunCount: revokeRes.abortedRunCount,
              staledFiberIds: revokeRes.staledFiberIds,
            };
          } else {
            const liveActive = deps.workspaceGrantStore?.findActiveGrant({
              spaceId: space.id,
              canonicalMountRoot: pendingRevokeProposal.canonicalMountRoot,
            });
            if (liveActive && liveActive.id !== pendingRevokeProposal.grantId) {
              grantRevokeOutcome = { status: "failed", reason: "GrantSupersededByReentrust" };
            } else if (revokeRes && (revokeRes.alreadyRevoked || revokeRes.alreadyExpired)) {
              grantRevokeOutcome = {
                status: "already_revoked",
                grantId: revokeRes.grant.id,
                grantVersion: revokeRes.grant.grantVersion,
                canonicalMountRoot: revokeRes.grant.canonicalMountRoot,
              };
            } else {
              grantRevokeOutcome = { status: "failed", reason: "WorkspaceGrantNotFound" };
            }
          }
        } catch (revokeErr) {
          const rawErr = redactOutboundWireText(
            revokeErr instanceof Error ? revokeErr.message : String(revokeErr),
            activeRedactor,
            deps.redactor,
          ).trim();
          grantRevokeOutcome = {
            status: "failed",
            reason: rawErr.slice(0, 500) || "grant_revoke_failed",
          };
        }
        revokeOutcomeStatus = grantRevokeOutcome.status;
        publicOutcome = { ...rest, grantRevokeOutcome };
      } else {
        if ("grantRevokeOutcome" in outcome && outcome.grantRevokeOutcome) {
          revokeOutcomeStatus = outcome.grantRevokeOutcome.status;
        }
        publicOutcome = outcome as unknown as Record<string, unknown>;
      }
      const safeOutcome = redactOutboundWireUnknown(publicOutcome, activeRedactor, deps.redactor) as Record<string, unknown>;
      if ("grantOutcome" in outcome && outcome.grantOutcome?.status === "created") {
        createdGrantRef = { grantId: outcome.grantOutcome.grantId, grantVersion: outcome.grantOutcome.grantVersion };
        createdMountRoot =
          peekCheck.fiber.grantProposal?.canonicalMountRoot ??
          ("manifest" in outcome ? (outcome.manifest.grantProposal?.canonicalMountRoot ?? null) : null);
      }
      if ("manifest" in outcome) {
        const hasAmbiguous =
          outcome.manifest.ambiguousEffectIds.length > 0 ||
          outcome.manifest.files.some((f) => {
            if (f.commitState === "outcome_unknown") return true;
            const st = deps.kernel.getEffect(f.preassignedEffectId)?.state;
            return st === "OutcomeUnknown" || st === "Dispatched";
          });
        if (outcome.status === "compensation_incomplete" || hasAmbiguous) {
          haltContinuationReason = hasAmbiguous
            ? "OutcomeUnknown: batch effect outcome is unknown; continuation halted without replay"
            : "CompensationIncomplete: batch rollback was incomplete; continuation halted without replay";
        }
      }
      resumeOutcome = safeOutcome;
    } else {
      if (grantDecision !== undefined) {
        return {
          httpStatus: 400,
          body: {
            error:
              grantDecision.mode === "revoke"
                ? "GrantRevokeProposalMissing: MCP effect fibers do not support directory grant revocation"
                : "GrantProposalMissing: MCP effect fibers do not support directory workspace grants",
          },
        };
      }
      if (!isUnrestrictedHuman(auth)) return { httpStatus: 403, body: { error: "SovereignGateDenied: resuming an MCP effect fiber requires unrestricted human authority" } };
      const mcpRes = await withSpaceBatchMutex(space.id, async (): Promise<{ ok: true; outcome: Record<string, unknown>; haltReason?: string } | { ok: false; resp: RunS2FiberResumeOutcome }> => {
        const loaded = loadSuspendedFiberChecked(peekBackend, space.id, fiberId, activeRedactor, deps.redactor);
        if (!loaded.ok) {
          if (loaded.resp.body.status === "wake_rejected") {
            safeDeleteSnapshot(deps.dataDir, space.compartmentId, fiberId);
          }
          return loaded;
        }
        const { fiber } = loaded;
        const markStale = (wakeState: string, rejectReason: string): { ok: false; resp: RunS2FiberResumeOutcome } => {
          const safeRejectReason = redactOutboundWireText(rejectReason, activeRedactor, deps.redactor);
          fiber.status = "stale";
          fiber.staleReason = normalizeStaleReason(safeRejectReason);
          fiber.updatedAtMs = now();
          peekBackend.saveSuspendedFiber(fiber);
          if (fiber.effectId) { try { deps.kernel.cancelEffect(fiber.effectId); } catch { /* best-effort */ } }
          safeDeleteSnapshot(deps.dataDir, space.compartmentId, fiberId);
          return { ok: false, resp: { httpStatus: 409, body: { status: "wake_rejected", fiberId, wakeState, reason: safeRejectReason } } };
        };
        let origBot: Bot | null = null;
        let origBotCap: BotCapPreset | null = null;
        if (fiber.ownership.ownerBotId) {
          const found = deps.store.bots.getBot(fiber.ownership.ownerBotId);
          if (found && isBotCompartmentShredded(deps, found)) return { ok: false, resp: { httpStatus: 410, body: { error: `CompartmentShredded: bot '${found.id}' was crypto-shredded` } } };
          const mount = found ? deps.store.bots.listSpaceBots(space.id).find((sb) => sb.botId === found.id && sb.status === "active") : undefined;
          if (!found || found.lifecycleState === "archived" || !mount) return markStale("NeedsReauthorization", `OriginatingBotUnavailable:${fiber.ownership.ownerBotId}`);
          origBot = found; origBotCap = attenuateBotCapPreset(found.capPreset, mount.capCeiling);
        }
        const botMeta = origBot ? { botId: origBot.id, botCompartmentId: origBot.compartmentId } : {};
        if (!approved) {
          if (fiber.effectId) { try { deps.kernel.cancelEffect(fiber.effectId); } catch { /* best-effort */ } }
          fiber.status = "rejected"; fiber.updatedAtMs = now(); peekBackend.saveSuspendedFiber(fiber);
          peekBackend.emitDaemonEvent?.("s2.fiber_resumed", { spaceId: space.id, fiberId, kind: "mcp_effect", approved: false, effectId: fiber.effectId ?? null, reason: safeReason ?? "rejected_by_human", ...botMeta });
          return { ok: true, outcome: { status: "rejected", fiberId, kind: "mcp_effect", effectId: fiber.effectId ?? null } };
        }
        if (!fiber.effectId || !fiber.connectorId) return markStale("NeedsReauthorization", "MissingMcpEffectMetadata");
        const safeConnectorId = resolveSafeMcpConnectorDisplayId(fiber.connectorId, activeRedactor, deps.redactor, fiber.toolName);
        const connector = deps.store.mcp.getConnector(fiber.connectorId);
        if (!connector || connector.lifecycleState !== "active" || !connector.allowedSpaceIds.includes(space.id)) return markStale("NeedsReauthorization", "ConnectorUnavailable");
        if (origBotCap && (!origBotCap.allowedRights.includes("Propose") || (!origBotCap.allowExternalEgress && (connector.transport === "streamable_http" || connector.trustTier === "third_party")))) return markStale("NeedsReauthorization", "CapCeilingDenied");
        const wake = deps.kernel.claimAndValidateWake({ fiberId: fiber.fiberId, generation: fiber.generation, workerId: "daemon-human-resume", currentProgramHash: fiber.programHash, cap, kekId: space.compartmentId });
        if (!wake.ok) return markStale(wake.state, wake.reason ?? "WakeRejected");
        const basis = peekBackend.validateRunBasis();
        if (!basis.ok || peekBackend.mandateFingerprint() !== fiber.mandateFingerprint) return markStale("NeedsReauthorization", !basis.ok ? basis.reason : "MandateFingerprintChanged");
        const eff = deps.kernel.getEffect(fiber.effectId);
        if (!eff) return markStale("NeedsReauthorization", "EffectNotFound");
        if (eff.state === "Prepared") deps.kernel.authorizeEffect(fiber.effectId, HUMAN_PORT_ID);
        else if (eff.state !== "Authorized") return markStale("NeedsReauthorization", `EffectStateInvalid:${String(eff.state)}`);
        let disp: Awaited<ReturnType<typeof deps.mcpManager.dispatchStagedTool>>;
        try { disp = await deps.mcpManager.dispatchStagedTool({ connector, spaceId: space.id, compartmentId: space.compartmentId, effectId: fiber.effectId, redactor: activeRedactor }); }
        catch (err) {
          const rawMsg = err instanceof Error ? err.message : "DispatchFailed";
          const replacedMsg = rawMsg.split(fiber.connectorId).join(safeConnectorId);
          const scrubbedErr =
            safeConnectorId !== fiber.connectorId && rawMsg.includes(fiber.connectorId)
              ? err instanceof McpPortError
                ? new McpPortError(err.code, replacedMsg, err.status)
                : new Error(replacedMsg)
              : err;
          markStale("NeedsReauthorization", redactOutboundWireText(scrubbedErr instanceof Error ? scrubbedErr.message : rawMsg, activeRedactor, deps.redactor));
          return { ok: false, resp: mapResumeError(scrubbedErr, activeRedactor, deps.redactor) };
        }
        const liveEffectState = deps.kernel.getEffect(fiber.effectId)?.state ?? disp.state;
        const isUnknownOrDispatched =
          disp.state === "OutcomeUnknown" ||
          disp.state === "Dispatched" ||
          liveEffectState === "OutcomeUnknown" ||
          liveEffectState === "Dispatched";
        const effectiveState = isUnknownOrDispatched
          ? (liveEffectState === "OutcomeUnknown" || disp.state === "OutcomeUnknown" ? "OutcomeUnknown" : "Dispatched")
          : disp.state;
        fiber.status = "resumed"; fiber.updatedAtMs = now(); peekBackend.saveSuspendedFiber(fiber);
        peekBackend.emitDaemonEvent?.("s2.fiber_resumed", {
          spaceId: space.id,
          fiberId,
          kind: "mcp_effect",
          approved: true,
          effectId: fiber.effectId,
          effectState: effectiveState,
          connectorId: safeConnectorId,
          ...botMeta,
        });
        return {
          ok: true,
          outcome: {
            status: "dispatched",
            effectState: effectiveState,
            ...(isUnknownOrDispatched ? { replayForbidden: true } : {}),
            fiberId,
            kind: "mcp_effect",
            effectId: fiber.effectId,
            connectorId: safeConnectorId,
            toolName: fiber.toolName ?? null,
            witnessSha256: disp.witnessSha256,
            result: redactOutboundWireUnknown(disp.result, activeRedactor, deps.redactor),
          },
          ...(isUnknownOrDispatched
            ? {
                haltReason: `${effectiveState}: MCP effect outcome is ${effectiveState}; continuation halted without replay`,
              }
            : {}),
        };
      });
      if (!mcpRes.ok) return mcpRes.resp;
      resumeOutcome = mcpRes.outcome;
      if (mcpRes.haltReason) haltContinuationReason = mcpRes.haltReason;
    }
  } catch (err) {
    try {
      const currentFiber = peekBackend.loadSuspendedFiber(fiberId);
      const currentBatch = currentFiber?.batchId ? peekBackend.loadBatchManifest(currentFiber.batchId) : undefined;
      const hasAmbiguousEffect = Boolean(
        currentBatch?.files.some((f) => {
          const st = deps.kernel.getEffect(f.preassignedEffectId)?.state;
          return st === "OutcomeUnknown" || st === "Dispatched";
        }),
      );
      if (!currentFiber || currentFiber.status !== "suspended" || hasAmbiguousEffect) {
        safeDeleteSnapshot(deps.dataDir, space.compartmentId, fiberId);
      }
    } catch { /* best-effort cleanup when fiber or compartment is unreadable */ }
    return mapResumeError(err, activeRedactor, deps.redactor);
  }

  const detachRequested = params.detachOnDisconnect === true;
  if (continueRun !== true) { safeDeleteSnapshot(deps.dataDir, space.compartmentId, fiberId); return { httpStatus: 200, body: resumeOutcome }; }
  const failContinuation = (err: string): RunS2FiberResumeOutcome => ({
    httpStatus: 200,
    body: {
      ...resumeOutcome,
      continuationCompleted: false,
      ...(detachRequested ? { continuationDetached: false } : {}),
      continuationError: redactOutboundWireText(err, activeRedactor, deps.redactor),
    },
  });
  if (haltContinuationReason) {
    safeDeleteSnapshot(deps.dataDir, space.compartmentId, fiberId);
    const halted = failContinuation(haltContinuationReason);
    params.onPhase1Settled?.(halted.body);
    return halted;
  }
  if (detachRequested && (!approved || resumeOutcome.status === "rejected" || resumeOutcome.status === "rolled_back")) {
    safeDeleteSnapshot(deps.dataDir, space.compartmentId, fiberId);
    const stoppedBody: Record<string, unknown> = {
      ...resumeOutcome,
      continuationCompleted: false,
      continuationDetached: false,
      ...(resumeOutcome.status === "rolled_back" ? { continuationError: "BatchRolledBack: continuation halted" } : {}),
    };
    params.onPhase1Settled?.(stoppedBody);
    return { httpStatus: 200, body: stoppedBody };
  }

  let turnRedactor: ReturnType<typeof buildTurnRedactor> | null = null;
  let linkedAbort: ReturnType<typeof createLinkedTurnAbort> | null = null;
  let steerQueue: S2MessageQueue | null = null;
  let registeredRunKey: string | null = null;
  let detachedHandedOff = false;
  try {
    const snapshot = consumeS2ResumeSnapshot({ dataDir: deps.dataDir, kernel: deps.kernel, compartmentId: space.compartmentId, fiberId });
    if (!snapshot) {
      const res = failContinuation("ResumeSnapshotNotFound");
      params.onPhase1Settled?.(res.body);
      return res;
    }
    if (!peekBackend.validateRunBasis().ok || snapshot.spaceId !== space.id || snapshot.authorityEpoch !== deps.kernel.getAuthorityEpoch() || snapshot.mandateFingerprint !== computeSpaceMandateFingerprint(deps.store, space.id)) {
      const res = failContinuation("StaleResumeBasis");
      params.onPhase1Settled?.(res.body);
      return res;
    }

    // Incremental review boundary #3: C3 revoke continuations (keyed strictly by `fiber.grantRevokeProposal`)
    // are hard-downgraded to strictly read-only zero-tool final replies (no writes, no tools, no steerQueue).
    const isRevokeContinuation = isRevokeFiber;
    if (detachRequested && (isRevokeContinuation || snapshot.botId !== null || snapshot.actorId !== actorId)) {
      const res = failContinuation("UnsupportedDetachedOption: detached resume requires personal main-agent owner run");
      params.onPhase1Settled?.(res.body);
      return res;
    }
    let bot: Bot | null = null;
    let liveCap: BotCapPreset;
    if (isRevokeContinuation) {
      liveCap = { ...DEFAULT_BOT_CAP_PRESET, allowFileWrite: false, allowExternalEgress: false, allowedRights: ["ReadPlain"] };
    } else if (snapshot.botId) {
      const foundBot = deps.store.bots.getBot(snapshot.botId);
      const mount = deps.store.bots.listSpaceBots(space.id).find((sb) => sb.botId === snapshot.botId && sb.status === "active");
      if (!foundBot || isBotCompartmentShredded(deps, foundBot) || (snapshot.botCompartmentId && foundBot.compartmentId !== snapshot.botCompartmentId) || foundBot.lifecycleState === "archived" || !mount) {
        return failContinuation("OriginatingActorUnavailable");
      }
      bot = foundBot;
      liveCap = attenuateBotCapPreset(foundBot.capPreset, mount.capCeiling);
    } else {
      liveCap = { ...DEFAULT_BOT_CAP_PRESET, allowFileWrite: true, allowExternalEgress: auth.isHuman === true, allowedRights: ["ReadPlain", "Propose", "Commit"] };
    }

    const callerScanner = getCallerSpaceScanner(deps, spaceScopedAuth, space);
    const s2RunConfig = buildRuntimeS2RunConfig({ registry: deps.s2AssetRegistry, dataDir: deps.dataDir, space, botId: snapshot.botId, redactor: activeRedactor, scanner: callerScanner });
    const remainingSteps = isRevokeContinuation
      ? 0
      : Math.max(0, Math.min(S2_HARD_KERNEL_CEILINGS.absoluteMaxToolSteps, s2RunConfig.policy.loop.maxToolSteps) - snapshot.priorStepsExecuted);
    const effectiveSpendCeiling = snapshot.maxSpendUsdPerTurn !== null ? Math.min(snapshot.maxSpendUsdPerTurn, liveCap.maxSpendUsdPerTurn) : liveCap.maxSpendUsdPerTurn;
    const remainingCostUsd = Math.max(0, effectiveSpendCeiling - snapshot.priorCostUsd);
    if (remainingCostUsd <= 0) {
      const res = failContinuation("BudgetExceededError: remaining turn budget exhausted");
      params.onPhase1Settled?.(res.body);
      return res;
    }

    const { excludedBotIds, excludedCompartmentIds } = collectShreddedExclusions(deps);
    const safeInitialVault = snapshot.vaultSnapshot.filter((e) => !isPersistedOriginExcluded(e, excludedBotIds, excludedCompartmentIds));
    const repairedHistory = scrubAndRepairPersistedHistory(snapshot.history, excludedBotIds, excludedCompartmentIds);
    const safeSnapshot: S2ResumeSnapshot = { ...snapshot, history: repairedHistory.messages, turnHistoryStartIndex: repairedHistory.turnHistoryStartIndex, vaultSnapshot: safeInitialVault };

    const continuationOwnerGrantEligible =
      !isRevokeContinuation &&
      ownerGrantEligible &&
      bot === null &&
      snapshot.actorId === actorId &&
      snapshot.actorScope === "silan:brain";
    let onBeforeMutationRef: ((effectRef: string) => void) | null = null;
    const registry = createBuiltinS2ToolRegistry({ enableExplicitDirectoryGrants: continuationOwnerGrantEligible });
    let liveAuthorizedNames: string[];
    let liveMountedNames: string[];
    let toolsRemoved: string[];
    if (isRevokeContinuation) {
      liveAuthorizedNames = [];
      liveMountedNames = [];
      toolsRemoved = [...snapshot.mountedToolNames];
    } else {
      const mcp = await discoverSpaceMcpS2Tools({
        deps, space, bot, auth, runId: snapshot.runId, conversationId: snapshot.conversationId, turnId: snapshot.turnId,
        capCeiling: bot || !auth.isHuman ? liveCap : undefined, policy: s2RunConfig.policy, redactor: activeRedactor, outboundRedactor: deps.redactor,
        onBeforeMutatingEffect: (ref) => onBeforeMutationRef?.(ref),
      });
      registry.registerMany(mcp.executableTools);
      const liveCapSet = new Set(registry.filterForCapabilities({ spaceId: space.id, allowFileWrite: liveCap.allowFileWrite, allowedRights: liveCap.allowedRights as Right[], allowedToolNames: bot?.toolWhitelist?.length ? bot.toolWhitelist : undefined, includeActivateTools: true }).map((d) => d.name));
      liveAuthorizedNames = snapshot.authorizedToolNames.filter((n) => liveCapSet.has(n));
      const liveAuthorizedSet = new Set(liveAuthorizedNames);
      liveMountedNames = snapshot.mountedToolNames.filter((n) => liveCapSet.has(n) && (n === "activate_tools" || liveAuthorizedSet.has(n)));
      const liveMountedSet = new Set(liveMountedNames);
      toolsRemoved = snapshot.mountedToolNames.filter((n) => !liveMountedSet.has(n));
    }

    const settledContent = redactOutboundWireText(JSON.stringify(approved ? resumeOutcome : { ok: false, rejectedByHuman: true, reason: safeReason ?? "rejected_by_human" }), activeRedactor, deps.redactor);
    const toolResultIsError = !approved || resumeOutcome.status === "rolled_back" || revokeOutcomeStatus === "failed";
    const resumedHistory = reconstructResumedHistory(safeSnapshot, registry, settledContent, toolResultIsError, toolsRemoved, now());
    if (!resumedHistory) {
      const res = failContinuation("ResumeHistoryInconsistent: originating assistant toolCall unavailable");
      params.onPhase1Settled?.(res.body);
      return res;
    }
    const apiKey = await resolveProviderApiKey(deps, snapshot.provider, space.id, auth);
    turnRedactor = buildTurnRedactor(activeRedactor, apiKey);
    const s2Executor = deps.executorRegistry.getExact("s2");
    if (!s2Executor) {
      const res = failContinuation("S2ExecutorUnavailable");
      params.onPhase1Settled?.(res.body);
      return res;
    }

    const memAccess = resolveMemoryReadAccess(deps, auth, { spaceId: space.id, botId: bot?.id ?? null, callerMode: bot ? "bot" : undefined });
    const validateResumeBasis = (): { ok: true } | { ok: false; reason: string } => {
      const curSpace = deps.store.getSpace(space.id);
      if (!curSpace || isSpaceCompartmentShredded(deps, curSpace)) return { ok: false, reason: "compartment_shredded" };
      if (curSpace.lifecycleState === "archived") return { ok: false, reason: "space_archived" };
      if (bot) {
        const b = deps.store.bots.getBot(bot.id);
        const m = deps.store.bots.listSpaceBots(space.id).find((sb) => sb.botId === bot.id && sb.status === "active");
        if (!b || isBotCompartmentShredded(deps, b)) return { ok: false, reason: "compartment_shredded" };
        if (b.lifecycleState === "archived" || !m) return { ok: false, reason: "bot_changed" };
      }
      if (deps.kernel.getAuthorityEpoch() !== snapshot.authorityEpoch) return { ok: false, reason: "authority_epoch_advanced" };
      if (computeSpaceMandateFingerprint(deps.store, space.id) !== snapshot.mandateFingerprint) return { ok: false, reason: "mandate_changed" };
      if (createdGrantRef && deps.workspaceGrantStore) {
        const grantCheck = deps.workspaceGrantStore.verifyActiveGrantVersion({
          expectedRef: createdGrantRef,
          expectedSpaceId: space.id,
          expectedCompartmentId: space.compartmentId,
          expectedOwnerActorId: snapshot.actorId,
          ...(createdMountRoot ? { expectedCanonicalMountRoot: createdMountRoot } : {}),
          currentAuthorityEpoch: snapshot.authorityEpoch,
          currentMandateFingerprint: snapshot.mandateFingerprint,
          clockTrapped: deps.kernel.isClockTrapped(),
          nowMs: now(),
        });
        if (!grantCheck.ok) return { ok: false, reason: `workspace_grant_invalid:${grantCheck.reason}` };
      }
      return { ok: true };
    };

    if (detachRequested && deps.enableDetachedRuns === true && deps.store.attempts.isDetachedStorageEnabled()) {
      const detachedAttempt = deps.store.attempts.createFailoverAttempt({
        runId: snapshot.runId,
        turnId: snapshot.turnId,
        conversationId: snapshot.conversationId,
        spaceId: space.id,
        ownerActorId: actorId,
        botId: null,
        sourceCompartmentIds: [space.compartmentId],
      });
      const attemptId = detachedAttempt.attemptId;
      const runAbort = new AbortController();
      const detachedSteerQueue = new S2MessageQueue({
        steeringMode: s2RunConfig.policy.loop.steeringMode,
        followUpMode: s2RunConfig.policy.loop.followUpMode,
        nowMs: deps.nowMs,
      });
      const detachedRedactor = turnRedactor;
      const effectCollector = new DetachedEffectSummaryCollector();
      let observerDetached = false;
      let streamStarted = false;
      let stepDispatched = false;
      let anyUsageObserved = false;
      let unsettledDispatchPending = false;
      let readySettled = false;
      let resolveReady!: () => void;
      const readyPromise = new Promise<void>((res) => {
        resolveReady = () => {
          if (readySettled) return;
          readySettled = true;
          res();
        };
      });
      let earlySettledOutcome: RunS2FiberResumeOutcome | null = null;

      deps.store.attempts.bindSignalAttempt(runAbort.signal, attemptId);
      deps.store.attempts.recordRunRuntimeMeta(
        { spaceId: space.id, runId: snapshot.runId, botId: null, ownerActorId: actorId },
        { clearAbortReason: true },
      );
      deps.activeS2RunAborts.set(snapshot.runId, {
        spaceId: space.id,
        botId: null,
        ownerActorId: actorId,
        controller: runAbort,
        steerQueue: detachedSteerQueue,
        ...(createdGrantRef ? { activeGrantIds: new Set([createdGrantRef.grantId]) } : {}),
        ...(createdMountRoot ? { activeMountRoots: new Set([createdMountRoot]) } : {}),
      });

      const recordDispatched = (effectRef: string) => {
        try { deps.store.attempts.recordDispatchedEffect(attemptId, effectRef); } catch { /* ignore */ }
        effectCollector.observeDispatchedEffect(effectRef);
      };
      onBeforeMutationRef = recordDispatched;
      const markProviderDispatch = () => {
        stepDispatched = true;
        unsettledDispatchPending = true;
        try { deps.store.attempts.markAttemptCostDispatchStarted(attemptId); } catch { /* ignore */ }
      };

      const detachedStepReq: ExecutorStepRequest = {
        runId: snapshot.runId, turnId: snapshot.turnId, spaceId: space.id, compartmentId: space.compartmentId, botId: null,
        provider: snapshot.provider, modelId: snapshot.modelId, staticSystemPrefix: snapshot.staticSystemPrefix,
        staticSystemSections: snapshot.staticSystemSections,
        dynamicContext: snapshot.dynamicContext, prompt: "", turnKind: "space_runtime", conversationId: snapshot.conversationId, thinkingEffort: snapshot.thinkingEffort,
        explicitWeight: snapshot.turnWeight, allowedTools: liveMountedNames, authorizedTools: liveAuthorizedNames, initialMountedTools: liveMountedNames,
        capCeiling: liveCap, mountedFolders: space.mountedFolders, maxTokens: snapshot.maxTokens, maxToolSteps: remainingSteps,
        maxCostUsd: remainingCostUsd, apiKey, redactor: detachedRedactor.executorRedactor, outboundRedactor: deps.redactor,
        scanner: callerScanner, s2ToolRegistry: registry, s2InitialHistory: resumedHistory, s2InitialVaultEntries: safeInitialVault,
        s2SteerQueue: detachedSteerQueue,
        ...(continuationOwnerGrantEligible ? { s2ExtraGuidelines: buildExplicitDirectoryGrantGuidelines() } : {}),
        s2Backend: createS2ToolBackend({
          deps, auth: spaceScopedAuth, ownerGrantEligible: continuationOwnerGrantEligible, space, bot: null,
          actorId: snapshot.actorId, actorScope: snapshot.actorScope, runId: snapshot.runId,
          memoryCtx: memAccess.ok ? memAccess.ctx : undefined, redactor: detachedRedactor.executorRedactor,
          leakFirewall: spaceLeakFirewall, validateRunBasis: validateResumeBasis,
          onBeforeMutatingEffect: recordDispatched,
        }),
        s2Kernel: deps.kernel,
        s2Cap: mintSpaceS2Cap({ deps, spaceId: space.id, compartmentId: space.compartmentId, subject: snapshot.actorScope, allowedRights: liveCap.allowedRights as Right[], allowFileWrite: liveCap.allowFileWrite }),
        s2Policy: s2RunConfig.policy, s2PromptBundle: s2RunConfig.promptBundle, s2PromptBundleHash: s2RunConfig.promptBundleHash, s2PolicyHash: s2RunConfig.policyHash,
        s2WorkspaceSummary: snapshot.workspaceSummary, s2SpaceInstructions: snapshot.spaceInstructions, validateRunBasis: validateResumeBasis,
        onDispatchedEffect: recordDispatched,
        onBeforeProviderDispatch: markProviderDispatch,
        onUsageObserved: (usage) => {
          anyUsageObserved = true;
          unsettledDispatchPending = usage.usageOrigin === "unavailable";
          try { deps.store.attempts.recordAttemptStepCostSettled(attemptId, usage.usageOrigin); } catch { /* ignore */ }
        },
        onEvent: (ev) => {
          effectCollector.observeExecutorEvent(ev);
          if (!observerDetached) params.onExecutorEvent?.(ev);
        },
        onModelStreamEvent: (ev) => {
          if (!observerDetached) params.onModelStreamEvent?.(ev);
        },
        onStreamReady: () => {
          streamStarted = true;
          resolveReady();
        },
        signal: runAbort.signal,
      };

      const mapDetachedTerminalRunStatus = (
        status: DetachedAttemptStatus,
        stopReason: DetachedAttemptStopReason | null,
        suspendedFiberId: string | null = null,
      ): "completed" | "suspended" | "stopped" | "revoked" | "interrupted" | "failed_clean" | "failed_dirty" => {
        if (status === "completed") return suspendedFiberId !== null ? "suspended" : "completed";
        if (status === "interrupted") return "interrupted";
        if (status === "failed_dirty") return "failed_dirty";
        if (status === "failed_clean" || status === "failed_over") return "failed_clean";
        if (stopReason === "user_stop") return "stopped";
        if (stopReason === "authority_revoked" || stopReason === "authority_flipped") return "revoked";
        return "interrupted";
      };

      const emitDetachedResumeTerminalEvent = (info: {
        continuationCompleted: boolean;
        runStatus: "completed" | "suspended" | "stopped" | "revoked" | "interrupted" | "failed_clean" | "failed_dirty";
        stopReason?: DetachedAttemptStopReason | null;
        suspendedFiberId?: string | null;
        replayForbidden?: boolean;
      }): void => {
        try {
          const liveSpace = deps.store.getSpace(space.id);
          if (!liveSpace || isSpaceCompartmentShredded(deps, liveSpace)) return;
          deps.store.emitEvent({
            type: "s2.fiber_resumed",
            spaceId: space.id,
            entityId: fiberId,
            authorityEpoch: deps.kernel.getAuthorityEpoch(),
            payload: {
              spaceId: space.id,
              fiberId,
              runId: snapshot.runId,
              attemptId,
              approved,
              continuationCompleted: info.continuationCompleted,
              runStatus: info.runStatus,
              ...(info.suspendedFiberId !== undefined ? { suspendedFiberId: info.suspendedFiberId } : {}),
              ...(info.stopReason ? { stopReason: info.stopReason } : {}),
              ...(info.replayForbidden ? { replayForbidden: true } : {}),
            },
          });
        } catch {
          // Best-effort non-sensitive wakeup; never trigger replay or alter already-settled attempt/effects
        }
      };

      const completionPromise: Promise<RunS2FiberResumeOutcome> = (async () => {
        try {
          const stepRes = await s2Executor.executeStep(detachedStepReq);
          if (runAbort.signal.aborted) {
            const stopReason = resolveDetachedStopReason(deps.activeS2RunAborts.get(snapshot.runId), runAbort.signal);
            if (stepDispatched && (!anyUsageObserved || unsettledDispatchPending)) {
              deps.store.attempts.latchAttemptCostUnsettled(attemptId);
            }
            const isDirty = deps.store.attempts.hasDispatchedEffects(attemptId);
            deps.store.attempts.settleDetachedAttempt(attemptId, {
              status: "aborted",
              stopReason,
              effectSummary: effectCollector.snapshot({ settleRunningAsError: true }),
            });
            emitDetachedResumeTerminalEvent({
              continuationCompleted: false,
              runStatus: mapDetachedTerminalRunStatus("aborted", stopReason),
              stopReason,
              replayForbidden: isDirty,
            });
            return failContinuation("S2Aborted: run aborted before commit");
          }
          const finalBasis = validateResumeBasis();
          if (!finalBasis.ok) {
            const isRevoked = /^workspace_grant_invalid:|authority_epoch_advanced|mandate_changed/i.test(finalBasis.reason);
            if (stepDispatched && (!anyUsageObserved || unsettledDispatchPending)) {
              deps.store.attempts.latchAttemptCostUnsettled(attemptId);
            }
            const isDirty = deps.store.attempts.hasDispatchedEffects(attemptId);
            const terminalStatus: DetachedAttemptStatus = isRevoked ? "aborted" : isDirty ? "failed_dirty" : "failed_clean";
            const stopReason: DetachedAttemptStopReason | null = isRevoked ? "authority_revoked" : null;
            deps.store.attempts.settleDetachedAttempt(attemptId, {
              status: terminalStatus,
              stopReason,
              effectSummary: effectCollector.snapshot({ settleRunningAsError: true }),
            });
            emitDetachedResumeTerminalEvent({
              continuationCompleted: false,
              runStatus: mapDetachedTerminalRunStatus(terminalStatus, stopReason),
              stopReason,
              replayForbidden: isDirty,
            });
            return failContinuation(`StaleResumeBasis: ${finalBasis.reason}`);
          }
          const safeReply = redactOutboundWireText(stepRes.text, detachedRedactor.executorRedactor, deps.redactor);
          persistS2TurnOutcome({
            deps, space, bot: null, compartmentId: space.compartmentId, conversationId: snapshot.conversationId, turnId: snapshot.turnId,
            runId: snapshot.runId, actorId: snapshot.actorId, actorScope: snapshot.actorScope, provider: snapshot.provider, modelId: snapshot.modelId,
            turnWeight: snapshot.turnWeight, thinkingEffort: snapshot.thinkingEffort, maxTokens: snapshot.maxTokens,
            maxSpendUsdPerTurn: effectiveSpendCeiling, staticSystemPrefix: snapshot.staticSystemPrefix,
            dynamicContext: snapshot.dynamicContext, s2RunConfig,
            priorStepsOffset: snapshot.priorStepsExecuted, priorCostOffset: snapshot.priorCostUsd,
            stepResult: stepRes, redactor: detachedRedactor.executorRedactor, validateRunBasis: validateResumeBasis,
          });
          if (!stepRes.suspendedFiberId && safeReply.trim().length > 0 && validateResumeBasis().ok) {
            try { deps.store.updateChatTurnReply(space.id, snapshot.turnId, safeReply); } catch { /* best-effort */ }
          }
          effectCollector.recordFinalMeta({
            batchIds: stepRes.batchIds,
            suspendedFiberId: stepRes.suspendedFiberId ?? null,
          });
          deps.store.attempts.settleDetachedAttempt(attemptId, {
            status: "completed",
            suspendedFiberId: stepRes.suspendedFiberId ?? null,
            effectSummary: effectCollector.snapshot(),
          });
          emitDetachedResumeTerminalEvent({
            continuationCompleted: true,
            runStatus: mapDetachedTerminalRunStatus("completed", null, stepRes.suspendedFiberId ?? null),
            suspendedFiberId: stepRes.suspendedFiberId ?? null,
          });
          return {
            httpStatus: 200 as const,
            body: {
              ...resumeOutcome,
              continuationCompleted: true,
              continuationDetached: true,
              continuationRunId: snapshot.runId,
              continuationAttemptId: attemptId,
              replyText: safeReply,
              toolsRemoved,
              s2Trace: stepRes.s2Trace,
              batchIds: stepRes.batchIds ?? [],
              suspendedFiberId: stepRes.suspendedFiberId ?? null,
            },
          };
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err ?? "ResumeContinuationFailed");
          const activeRun = deps.activeS2RunAborts.get(snapshot.runId);
          const isOutcomeUnknown = /OutcomeUnknown|failed_dirty/i.test(errMsg);
          const isGrantOrAuthRevoked = /\bGrantRevoked\b|workspace_grant_invalid:|authority_epoch_advanced|mandate_changed/i.test(errMsg);
          const isAbortErr =
            runAbort.signal.aborted ||
            isGrantOrAuthRevoked ||
            (err instanceof Error &&
              (err.name === "AbortError" ||
                /^(?:S2Aborted|ExecutorAborted|StoppedByUser|DaemonShuttingDown|GrantRevoked)\b/.test(err.message))) ||
            /\bS2 execution aborted\b/i.test(errMsg);
          const stopReason = isAbortErr ? resolveDetachedStopReason(activeRun, runAbort.signal, err) : null;
          let settledTerminalStatus: DetachedAttemptStatus =
            !isOutcomeUnknown && isAbortErr ? "aborted" : isOutcomeUnknown ? "failed_dirty" : "failed_clean";
          let settledStopReason: DetachedAttemptStopReason | null =
            settledTerminalStatus === "aborted" ? stopReason : null;
          let settledReplayForbidden = isOutcomeUnknown;
          try {
            if (stepDispatched && (!anyUsageObserved || unsettledDispatchPending)) {
              deps.store.attempts.latchAttemptCostUnsettled(attemptId);
            }
            const isDirty = isOutcomeUnknown || deps.store.attempts.hasDispatchedEffects(attemptId);
            settledReplayForbidden = isDirty;
            settledTerminalStatus = !isOutcomeUnknown && isAbortErr ? "aborted" : isDirty ? "failed_dirty" : "failed_clean";
            settledStopReason = settledTerminalStatus === "aborted" ? stopReason : null;
            deps.store.attempts.settleDetachedAttempt(attemptId, {
              status: settledTerminalStatus,
              stopReason: settledStopReason,
              effectSummary: effectCollector.snapshot({ settleRunningAsError: true }),
            });
          } catch {
            // Safe exit if DB already closed after bounded shutdown drain timeout
          }
          emitDetachedResumeTerminalEvent({
            continuationCompleted: false,
            runStatus: mapDetachedTerminalRunStatus(settledTerminalStatus, settledStopReason),
            stopReason: settledStopReason,
            replayForbidden: settledReplayForbidden,
          });
          const failRes = failContinuation(errMsg);
          if (!streamStarted) earlySettledOutcome = failRes;
          return failRes;
        } finally {
          detachedSteerQueue.close();
          if (deps.activeS2RunAborts.get(snapshot.runId)?.controller === runAbort) {
            deps.activeS2RunAborts.delete(snapshot.runId);
          }
          detachedRedactor.clear();
          resolveReady();
        }
      })();
      trackDetachedRunPromise(deps.activeS2RunAborts, completionPromise);
      detachedHandedOff = true;

      await readyPromise;
      if (!streamStarted && earlySettledOutcome && !params.stream) {
        return earlySettledOutcome;
      }
      const settledPayload: Record<string, unknown> = {
        ...resumeOutcome,
        continuationDetached: true,
        continuationRunId: snapshot.runId,
        continuationAttemptId: attemptId,
        continuationStatus: "running",
        runId: snapshot.runId,
        attemptId,
        turnId: snapshot.turnId,
        conversationId: snapshot.conversationId,
        streamCursor: deps.store.getLatestCursor(),
      };
      params.onDetachedReady?.({
        runId: snapshot.runId,
        attemptId,
        turnId: snapshot.turnId,
        conversationId: snapshot.conversationId,
        detachObserver: () => { observerDetached = true; },
        completion: completionPromise,
      });
      params.onPhase1Settled?.(settledPayload);
      return { httpStatus: 202, body: settledPayload };
    }

    linkedAbort = createLinkedTurnAbort(signal);
    steerQueue = isRevokeContinuation
      ? null
      : new S2MessageQueue({ steeringMode: s2RunConfig.policy.loop.steeringMode, followUpMode: s2RunConfig.policy.loop.followUpMode, nowMs: deps.nowMs });
    registeredRunKey = snapshot.runId;
    deps.activeS2RunAborts.set(registeredRunKey, {
      spaceId: space.id,
      botId: bot?.id ?? null,
      ownerActorId: actorId,
      controller: linkedAbort.controller,
      ...(steerQueue ? { steerQueue } : {}),
      ...(createdGrantRef ? { activeGrantIds: new Set([createdGrantRef.grantId]) } : {}),
      ...(createdMountRoot ? { activeMountRoots: new Set([createdMountRoot]) } : {}),
    });

    const stepReq: ExecutorStepRequest = {
      runId: snapshot.runId, turnId: snapshot.turnId, spaceId: space.id, compartmentId: space.compartmentId, botId: bot?.id ?? null, botCompartmentId: bot?.compartmentId,
      provider: snapshot.provider, modelId: snapshot.modelId, staticSystemPrefix: snapshot.staticSystemPrefix,
      staticSystemSections: isRevokeContinuation ? undefined : snapshot.staticSystemSections,
      dynamicContext: snapshot.dynamicContext, prompt: "", turnKind: "space_runtime", conversationId: snapshot.conversationId, thinkingEffort: snapshot.thinkingEffort,
      explicitWeight: snapshot.turnWeight, allowedTools: liveMountedNames, authorizedTools: liveAuthorizedNames, initialMountedTools: liveMountedNames,
      capCeiling: liveCap, mountedFolders: space.mountedFolders, maxTokens: snapshot.maxTokens, maxToolSteps: remainingSteps,
      maxCostUsd: remainingCostUsd, apiKey, redactor: turnRedactor.executorRedactor, outboundRedactor: deps.redactor,
      scanner: callerScanner, s2ToolRegistry: registry, s2InitialHistory: resumedHistory, s2InitialVaultEntries: safeInitialVault,
      ...(steerQueue ? { s2SteerQueue: steerQueue } : {}),
      ...(continuationOwnerGrantEligible ? { s2ExtraGuidelines: buildExplicitDirectoryGrantGuidelines() } : {}),
      s2Backend: createS2ToolBackend({ deps, auth: spaceScopedAuth, ownerGrantEligible: continuationOwnerGrantEligible, space, bot, actorId: snapshot.actorId, actorScope: snapshot.actorScope, runId: snapshot.runId, memoryCtx: memAccess.ok ? memAccess.ctx : undefined, redactor: turnRedactor.executorRedactor, leakFirewall: spaceLeakFirewall, validateRunBasis: validateResumeBasis }),
      s2Kernel: deps.kernel,
      s2Cap: mintSpaceS2Cap({ deps, spaceId: space.id, compartmentId: space.compartmentId, subject: bot ? `bot:${bot.id}` : snapshot.actorScope, allowedRights: liveCap.allowedRights as Right[], allowFileWrite: liveCap.allowFileWrite }),
      s2Policy: s2RunConfig.policy, s2PromptBundle: s2RunConfig.promptBundle, s2PromptBundleHash: s2RunConfig.promptBundleHash, s2PolicyHash: s2RunConfig.policyHash,
      s2WorkspaceSummary: snapshot.workspaceSummary, s2SpaceInstructions: snapshot.spaceInstructions, validateRunBasis: validateResumeBasis,
      onEvent: params.onExecutorEvent, onModelStreamEvent: params.onModelStreamEvent, signal: linkedAbort.controller.signal,
    };
    const stepRes = await s2Executor.executeStep(stepReq);
    const safeReply = redactOutboundWireText(stepRes.text, turnRedactor.executorRedactor, deps.redactor);
    persistS2TurnOutcome({
      deps, space, bot, compartmentId: space.compartmentId, conversationId: snapshot.conversationId, turnId: snapshot.turnId,
      runId: snapshot.runId, actorId: snapshot.actorId, actorScope: snapshot.actorScope, provider: snapshot.provider, modelId: snapshot.modelId,
      turnWeight: snapshot.turnWeight, thinkingEffort: snapshot.thinkingEffort, maxTokens: snapshot.maxTokens,
      maxSpendUsdPerTurn: effectiveSpendCeiling, staticSystemPrefix: snapshot.staticSystemPrefix,
      dynamicContext: snapshot.dynamicContext, s2RunConfig,
      priorStepsOffset: snapshot.priorStepsExecuted, priorCostOffset: snapshot.priorCostUsd,
      stepResult: stepRes, redactor: turnRedactor.executorRedactor, validateRunBasis: validateResumeBasis,
    });
    if (!stepRes.suspendedFiberId && safeReply.trim().length > 0 && validateResumeBasis().ok) {
      try { deps.store.updateChatTurnReply(space.id, snapshot.turnId, safeReply); } catch { /* best-effort */ }
    }
    deps.store.emitEvent({ type: "s2.fiber_resumed", spaceId: space.id, entityId: fiberId, authorityEpoch: deps.kernel.getAuthorityEpoch(), payload: { spaceId: space.id, fiberId, approved, continuationCompleted: true, ...(bot ? { botId: bot.id, botCompartmentId: bot.compartmentId } : {}) } });
    return { httpStatus: 200, body: { ...resumeOutcome, continuationCompleted: true, replyText: safeReply, toolsRemoved, s2Trace: stepRes.s2Trace, batchIds: stepRes.batchIds ?? [], suspendedFiberId: stepRes.suspendedFiberId ?? null } };
  } catch (err) {
    return failContinuation(err instanceof Error ? err.message : String(err));
  } finally {
    if (!detachedHandedOff) {
      steerQueue?.close();
      if (registeredRunKey) deps.activeS2RunAborts.delete(registeredRunKey);
      linkedAbort?.cleanup();
      turnRedactor?.clear();
    }
  }
}
