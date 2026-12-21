import { createBuiltinS2ToolRegistry, resumeSuspendedBatchCoEdit, S2MessageQueue, type S2HistoryMessage, type S2ToolDescriptor, type S2ToolRegistry } from "../../../packages/cognition/src/index.ts";
import { DEFAULT_BOT_CAP_PRESET, S2_HARD_KERNEL_CEILINGS, attenuateBotCapPreset, type Bot, type BotCapPreset, type S2ResumeSnapshot, type S2SuspendedFiberState, type Space } from "../../../packages/contracts/src/index.ts";
import type { Right } from "../../../packages/kernel/src/index.ts";
import { redactOutboundWireText, redactOutboundWireUnknown, type ExecutorEvent, type ExecutorStepRequest } from "../../../packages/ports/src/executor/index.ts";
import { McpPortError } from "../../../packages/ports/src/mcp/index.ts";
import type { ModelStreamEvent } from "../../../packages/ports/src/model/index.ts";
import type { OutputRedactor } from "../../../packages/secrets/src/index.ts";
import { deriveActorId, isUnrestrictedHuman } from "./route-helpers.ts";
import { computeSpaceMandateFingerprint } from "./routes-trust-cells.ts";
import { isBotCompartmentShredded, isSpaceCompartmentShredded } from "./runtime-basis.ts";
import { createLinkedTurnAbort, resolveMemoryReadAccess } from "./runtime-bot-turn.ts";
import { buildTurnRedactor, getCallerSpaceScanner, resolveProviderApiKey } from "./runtime-tools.ts";
import { discoverSpaceMcpS2Tools, resolveSafeMcpConnectorDisplayId } from "./s2-mcp-plugin.ts";
import { buildRuntimeS2RunConfig } from "./s2-space-instructions.ts";
import { createS2BatchSagaBackend, createS2ToolBackend, mintSpaceS2Cap, withSpaceBatchMutex } from "./s2-tool-backend.ts";
import { consumeS2ResumeSnapshot, deleteS2ResumeSnapshot, isPersistedOriginExcluded, scrubAndRepairPersistedHistory } from "./s2-trajectory-store.ts";
import { collectShreddedExclusions, persistS2TurnOutcome } from "./s2-turn-persistence.ts";
import { HUMAN_PORT_ID, type DaemonAuthContext, type DaemonRouterDeps } from "./types.ts";

export interface RunS2FiberResumeParams {
  deps: DaemonRouterDeps; auth: DaemonAuthContext; space: Space; fiberId: string; approved: boolean;
  reason?: string; continueRun?: boolean; signal?: AbortSignal;
  onExecutorEvent?: (ev: ExecutorEvent) => void; onModelStreamEvent?: (ev: ModelStreamEvent) => void;
}
export interface RunS2FiberResumeOutcome { readonly httpStatus: 200 | 400 | 403 | 404 | 409 | 410 | 422; readonly body: Record<string, unknown>; }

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
    : /(PreStateMismatch|NoteRevisionConflict|FiberAlreadySettled|BatchManifestNotStaged|BatchNotUndoable|StaleRunBasis|SpaceArchived)/.test(msg) ? 409
    : 400;
  return { httpStatus, body: { error: msg } };
}

function safeDeleteSnapshot(dataDir: string, compartmentId: string, fiberId: string): void {
  try { deleteS2ResumeSnapshot({ dataDir, compartmentId, fiberId }); } catch { /* best-effort */ }
}

function loadSuspendedFiberChecked(
  backend: ReturnType<typeof createS2BatchSagaBackend>, spaceId: string, fiberId: string,
): { ok: true; fiber: S2SuspendedFiberState } | { ok: false; resp: RunS2FiberResumeOutcome } {
  const fiber = backend.loadSuspendedFiber(fiberId);
  if (!fiber || fiber.spaceId !== spaceId) {
    return { ok: false, resp: backend.isFiberShredded?.(fiberId) ? { httpStatus: 410, body: { error: `CompartmentShredded: originating compartment for fiber '${fiberId}' was crypto-shredded` } } : { httpStatus: 404, body: { error: `SuspendedFiberNotFound: '${fiberId}'` } } };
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
  snapshot: S2ResumeSnapshot, registry: S2ToolRegistry, settledContent: string, approved: boolean, toolsRemoved: readonly string[], nowMs: number,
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
        isError: !approved,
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
  const { deps, auth, space, fiberId, approved, reason, continueRun, signal } = params;
  const actorId = deriveActorId(auth);
  const now = deps.nowMs ?? (() => Date.now());
  // RT4-W3-B1 / RT5-W3-B1: Scope named redaction, scanner, leakFirewall, and tool/saga backends strictly to `space.id`
  // so unrestricted-human resume never stamps foreign/global secret names (`[REDACTED:<NAME>]`) into this Space.
  const activeRedactor = deps.getRedactorForSpace(space.id);
  const spaceScopedAuth: DaemonAuthContext = { ...auth, spaceId: space.id };
  const spaceLeakFirewall = deps.getLeakFirewallForSpace(space.id);
  const safeReason = reason !== undefined ? redactOutboundWireText(reason, activeRedactor, deps.redactor) : undefined;
  const peekBackend = createS2BatchSagaBackend({ deps, auth: spaceScopedAuth, space, actorId, runId: null, redactor: activeRedactor, leakFirewall: spaceLeakFirewall });
  const cap = mintSpaceS2Cap({ deps, spaceId: space.id, compartmentId: space.compartmentId, subject: actorId, allowedRights: ["ReadPlain", "Propose", "Commit"], allowFileWrite: true });

  let resumeOutcome: Record<string, unknown>;
  try {
    const peekCheck = loadSuspendedFiberChecked(peekBackend, space.id, fiberId);
    if (!peekCheck.ok) return peekCheck.resp;

    if (peekCheck.fiber.kind === "batch_coedit" || peekCheck.fiber.kind === "confirmation") {
      const outcome = await resumeSuspendedBatchCoEdit({ fiberId, approved, reason: safeReason, backend: peekBackend, kernel: deps.kernel, trustCellStore: deps.trustCellStore, cap, signal });
      const safeOutcome = redactOutboundWireUnknown(outcome, activeRedactor, deps.redactor) as Record<string, unknown>;
      if (outcome.status === "wake_rejected") {
        safeDeleteSnapshot(deps.dataDir, space.compartmentId, fiberId);
        return { httpStatus: 409, body: safeOutcome };
      }
      resumeOutcome = safeOutcome;
    } else {
      if (!isUnrestrictedHuman(auth)) return { httpStatus: 403, body: { error: "SovereignGateDenied: resuming an MCP effect fiber requires unrestricted human authority" } };
      const mcpRes = await withSpaceBatchMutex(space.id, async (): Promise<{ ok: true; outcome: Record<string, unknown> } | { ok: false; resp: RunS2FiberResumeOutcome }> => {
        const loaded = loadSuspendedFiberChecked(peekBackend, space.id, fiberId);
        if (!loaded.ok) return loaded;
        const { fiber } = loaded;
        const markStale = (wakeState: string, rejectReason: string): { ok: false; resp: RunS2FiberResumeOutcome } => {
          fiber.status = "stale"; fiber.updatedAtMs = now(); peekBackend.saveSuspendedFiber(fiber);
          if (fiber.effectId) { try { deps.kernel.cancelEffect(fiber.effectId); } catch { /* best-effort */ } }
          safeDeleteSnapshot(deps.dataDir, space.compartmentId, fiberId);
          return { ok: false, resp: { httpStatus: 409, body: { status: "wake_rejected", fiberId, wakeState, reason: rejectReason } } };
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
        fiber.status = "resumed"; fiber.updatedAtMs = now(); peekBackend.saveSuspendedFiber(fiber);
        peekBackend.emitDaemonEvent?.("s2.fiber_resumed", { spaceId: space.id, fiberId, kind: "mcp_effect", approved: true, effectId: fiber.effectId, connectorId: safeConnectorId, ...botMeta });
        return { ok: true, outcome: { status: "dispatched", fiberId, kind: "mcp_effect", effectId: fiber.effectId, connectorId: safeConnectorId, toolName: fiber.toolName ?? null, witnessSha256: disp.witnessSha256, result: redactOutboundWireUnknown(disp.result, activeRedactor, deps.redactor) } };
      });
      if (!mcpRes.ok) return mcpRes.resp;
      resumeOutcome = mcpRes.outcome;
    }
  } catch (err) {
    return mapResumeError(err, activeRedactor, deps.redactor);
  }

  if (continueRun !== true) { safeDeleteSnapshot(deps.dataDir, space.compartmentId, fiberId); return { httpStatus: 200, body: resumeOutcome }; }
  const failContinuation = (err: string): RunS2FiberResumeOutcome => ({
    httpStatus: 200, body: { ...resumeOutcome, continuationCompleted: false, continuationError: redactOutboundWireText(err, activeRedactor, deps.redactor) },
  });

  let turnRedactor: ReturnType<typeof buildTurnRedactor> | null = null;
  let linkedAbort: ReturnType<typeof createLinkedTurnAbort> | null = null;
  let steerQueue: S2MessageQueue | null = null;
  let registeredRunKey: string | null = null;
  try {
    const snapshot = consumeS2ResumeSnapshot({ dataDir: deps.dataDir, kernel: deps.kernel, compartmentId: space.compartmentId, fiberId });
    if (!snapshot) return failContinuation("ResumeSnapshotNotFound");
    if (snapshot.spaceId !== space.id || snapshot.authorityEpoch !== deps.kernel.getAuthorityEpoch() || snapshot.mandateFingerprint !== computeSpaceMandateFingerprint(deps.store, space.id)) {
      return failContinuation("StaleResumeBasis");
    }

    let bot: Bot | null = null;
    let liveCap: BotCapPreset;
    if (snapshot.botId) {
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
    const remainingSteps = Math.max(0, Math.min(S2_HARD_KERNEL_CEILINGS.absoluteMaxToolSteps, s2RunConfig.policy.loop.maxToolSteps) - snapshot.priorStepsExecuted);
    const effectiveSpendCeiling = snapshot.maxSpendUsdPerTurn !== null ? Math.min(snapshot.maxSpendUsdPerTurn, liveCap.maxSpendUsdPerTurn) : liveCap.maxSpendUsdPerTurn;
    const remainingCostUsd = Math.max(0, effectiveSpendCeiling - snapshot.priorCostUsd);
    if (remainingCostUsd <= 0) return failContinuation("BudgetExceededError: remaining turn budget exhausted");

    const { excludedBotIds, excludedCompartmentIds } = collectShreddedExclusions(deps);
    const safeInitialVault = snapshot.vaultSnapshot.filter((e) => !isPersistedOriginExcluded(e, excludedBotIds, excludedCompartmentIds));
    const repairedHistory = scrubAndRepairPersistedHistory(snapshot.history, excludedBotIds, excludedCompartmentIds);
    const safeSnapshot: S2ResumeSnapshot = { ...snapshot, history: repairedHistory.messages, turnHistoryStartIndex: repairedHistory.turnHistoryStartIndex, vaultSnapshot: safeInitialVault };

    const registry = createBuiltinS2ToolRegistry();
    const mcp = await discoverSpaceMcpS2Tools({ deps, space, bot, auth, runId: snapshot.runId, conversationId: snapshot.conversationId, turnId: snapshot.turnId, capCeiling: bot || !auth.isHuman ? liveCap : undefined, policy: s2RunConfig.policy, redactor: activeRedactor, outboundRedactor: deps.redactor });
    registry.registerMany(mcp.executableTools);
    const liveCapSet = new Set(registry.filterForCapabilities({ spaceId: space.id, allowFileWrite: liveCap.allowFileWrite, allowedRights: liveCap.allowedRights as Right[], allowedToolNames: bot?.toolWhitelist?.length ? bot.toolWhitelist : undefined, includeActivateTools: true }).map((d) => d.name));
    const liveAuthorizedNames = snapshot.authorizedToolNames.filter((n) => liveCapSet.has(n));
    const liveAuthorizedSet = new Set(liveAuthorizedNames);
    const liveMountedNames = snapshot.mountedToolNames.filter((n) => liveCapSet.has(n) && (n === "activate_tools" || liveAuthorizedSet.has(n)));
    const liveMountedSet = new Set(liveMountedNames);
    const toolsRemoved = snapshot.mountedToolNames.filter((n) => !liveMountedSet.has(n));

    const settledContent = redactOutboundWireText(JSON.stringify(approved ? resumeOutcome : { ok: false, rejectedByHuman: true, reason: safeReason ?? "rejected_by_human" }), activeRedactor, deps.redactor);
    const resumedHistory = reconstructResumedHistory(safeSnapshot, registry, settledContent, approved, toolsRemoved, now());
    if (!resumedHistory) return failContinuation("ResumeHistoryInconsistent: originating assistant toolCall unavailable");
    const apiKey = await resolveProviderApiKey(deps, snapshot.provider, space.id, auth);
    turnRedactor = buildTurnRedactor(activeRedactor, apiKey);
    const s2Executor = deps.executorRegistry.getExact("s2");
    if (!s2Executor) return failContinuation("S2ExecutorUnavailable");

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
      return computeSpaceMandateFingerprint(deps.store, space.id) !== snapshot.mandateFingerprint ? { ok: false, reason: "mandate_changed" } : { ok: true };
    };

    linkedAbort = createLinkedTurnAbort(signal);
    steerQueue = new S2MessageQueue({ steeringMode: s2RunConfig.policy.loop.steeringMode, followUpMode: s2RunConfig.policy.loop.followUpMode, nowMs: deps.nowMs });
    registeredRunKey = snapshot.runId;
    deps.activeS2RunAborts.set(registeredRunKey, { spaceId: space.id, botId: bot?.id ?? null, ownerActorId: actorId, controller: linkedAbort.controller, steerQueue });

    const stepReq: ExecutorStepRequest = {
      runId: snapshot.runId, spaceId: space.id, compartmentId: space.compartmentId, botId: bot?.id ?? null, botCompartmentId: bot?.compartmentId,
      provider: snapshot.provider, modelId: snapshot.modelId, staticSystemPrefix: snapshot.staticSystemPrefix, staticSystemSections: snapshot.staticSystemSections,
      dynamicContext: snapshot.dynamicContext, prompt: "", turnKind: "space_runtime", conversationId: snapshot.conversationId, thinkingEffort: snapshot.thinkingEffort,
      explicitWeight: snapshot.turnWeight, allowedTools: liveMountedNames, authorizedTools: liveAuthorizedNames, initialMountedTools: liveMountedNames,
      capCeiling: liveCap, mountedFolders: space.mountedFolders, maxTokens: snapshot.maxTokens, maxToolSteps: remainingSteps,
      maxCostUsd: remainingCostUsd, apiKey, redactor: turnRedactor.executorRedactor, outboundRedactor: deps.redactor,
      scanner: callerScanner, s2ToolRegistry: registry, s2InitialHistory: resumedHistory, s2InitialVaultEntries: safeInitialVault, s2SteerQueue: steerQueue,
      s2Backend: createS2ToolBackend({ deps, auth: spaceScopedAuth, space, bot, actorId: snapshot.actorId, actorScope: snapshot.actorScope, runId: snapshot.runId, memoryCtx: memAccess.ok ? memAccess.ctx : undefined, redactor: turnRedactor.executorRedactor, leakFirewall: spaceLeakFirewall, validateRunBasis: validateResumeBasis }),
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
      try { deps.store.getDatabase().prepare(`UPDATE chat_turns SET assistant_reply = ? WHERE space_id = ? AND id = ?`).run(safeReply, space.id, snapshot.turnId); } catch { /* best-effort */ }
    }
    deps.store.emitEvent({ type: "s2.fiber_resumed", spaceId: space.id, entityId: fiberId, authorityEpoch: deps.kernel.getAuthorityEpoch(), payload: { spaceId: space.id, fiberId, approved, continuationCompleted: true, ...(bot ? { botId: bot.id, botCompartmentId: bot.compartmentId } : {}) } });
    return { httpStatus: 200, body: { ...resumeOutcome, continuationCompleted: true, replyText: safeReply, toolsRemoved, s2Trace: stepRes.s2Trace, batchIds: stepRes.batchIds ?? [], suspendedFiberId: stepRes.suspendedFiberId ?? null } };
  } catch (err) {
    return failContinuation(err instanceof Error ? err.message : String(err));
  } finally {
    steerQueue?.close();
    if (registeredRunKey) deps.activeS2RunAborts.delete(registeredRunKey);
    linkedAbort?.cleanup();
    turnRedactor?.clear();
  }
}
