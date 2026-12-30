import crypto from "node:crypto";
import { createTwoFilesPatch } from "diff";
import { z } from "zod";
import {
  buildS2NodeToolDescriptors, S2_NODE_TOOL_NAMES,
  type S2NodeToolName, type S2ToolDescriptor, type S2ToolInvocationContext, type S2ToolRegistry,
} from "../../../../packages/cognition/src/index.ts";
import type { S2ExecutableTool, S2ExecutableToolOutcome, S2ToolRuntimeEnv } from "../../../../packages/cognition/src/s2-middleware.ts";
import {
  IdSchema, NodeDispatchTaskBodySchema, S2SuspendedFiberStateSchema,
  type Bot, type BotCapPreset, type NodeDispatchTaskBody, type S2PromptBundle, type S2SuspendedFiberState, type Space,
} from "../../../../packages/contracts/src/index.ts";
import type { Right } from "../../../../packages/kernel/src/index.ts";
import { assertArtifactsDirIntegrity } from "../../../../packages/ports/src/effects/index.ts";
import {
  redactOutboundWireText, redactOutboundWireUnknown,
  type ExecutorPort, type ExecutorRegistry, type ExecutorStepRequest,
} from "../../../../packages/ports/src/executor/index.ts";
import type { TurnToolDefinition } from "../../../../packages/ports/src/model/index.ts";
import { RESERVED_INTERNAL_STORAGE_TASK_KINDS, STAGED_SPACE_INPUTS_PAYLOAD_KEY } from "../../../../packages/ports/src/nodes/index.ts";
import type { OutputRedactor } from "../../../../packages/secrets/src/index.ts";
import { deriveActorId } from "../routes/helpers.ts";
import { isSpaceCompartmentShredded } from "../runtime/basis.ts";
import {
  AdoptNodeLeaseBodySchema, executeGovernedSpaceNodeDispatch,
  loadStagedAdoptionReceipt, waitForDispatchedNodeLeaseResult, type AdoptNodeLeaseBody,
} from "../services/node-staged-adoption.ts";
import {
  checkLocalOnlyFence, isPlainObject, loadSpaceLocalOnlyPolicy, loadStagedLeaseInputBinding,
  resolveRequestedStagedTaskKind, Sha256PinSchema, SPACE_INPUT_PAYLOAD_KEY,
  SpaceInputDiffSchema, SpaceInputSingleSchema, validateSafeTargetRelativePath,
} from "../services/node-staged-inputs.ts";
import { verifyArtifactIntegrityFields, verifyTransformArtifactProposal } from "../services/node-staged-verification.ts";
import { computeSpaceMandateFingerprint } from "../services/trust-cells.ts";
import type { DaemonAuthContext, RouteSafeDaemonDeps } from "../types.ts";
import {
  hasNodeProposalFiber,
  loadNodeProposalPublicSummary,
  loadNodeProposalRecord,
  S2NodeProposalRecordSchema,
  saveNodeProposalRecord,
  settleApprovedNodeProposalAction,
  settleNodeProposalInResumePhase1,
  type S2NodeProposalRecord,
  type SettledNodeActionState,
} from "./node-proposal-settlement.ts";
import { createS2BatchSagaBackend, S2_CONFIRM_PROGRAM_HASH, scopeAuthToSpace } from "./saga-backend.ts";

export {
  hasNodeProposalFiber,
  loadNodeProposalPublicSummary,
  loadNodeProposalRecord,
  S2NodeProposalRecordSchema,
  saveNodeProposalRecord,
  settleApprovedNodeProposalAction,
  settleNodeProposalInResumePhase1,
  type S2NodeProposalRecord,
  type SettledNodeActionState,
};

const NodeCatalogArgsSchema = z
  .object({ includeRevoked: z.boolean().default(false), includeLeases: z.boolean().default(true), leaseLimit: z.number().int().min(1).max(25).default(10) })
  .strict();

const NodeDispatchSpaceInputSchema = z.union([SpaceInputSingleSchema, SpaceInputDiffSchema]);

const NodeDispatchArgsSchema = z
  .object({
    nodeId: IdSchema,
    taskKind: z.enum(["inspect_file_artifact", "inspect_binary_artifact", "aggregate_csv_table", "diff_files", "directory_inventory", "transform_text_artifact"]),
    effectClass: z.enum(["pure_read", "reversible"]).default("pure_read"),
    payload: z.record(z.string(), z.unknown()).default({}),
    spaceInput: NodeDispatchSpaceInputSchema.optional(),
    leaseTtlMs: z.number().int().min(1_000).max(300_000).default(60_000),
    waitForResult: z.boolean().default(true),
    waitTimeoutMs: z.number().int().min(200).max(25_000).default(6_000),
    autoAdopt: z.boolean().default(false),
    summary: z.string().trim().min(1).max(400).optional(),
  })
  .strict();

const NodeAdoptProposalArgsSchema = z
  .object({
    leaseId: IdSchema,
    summary: z.string().trim().min(1).max(400).optional(),
    expectedResultDigestSha256: Sha256PinSchema.optional(),
    expectedSourceSha256: Sha256PinSchema.optional(),
    expectedProposedSha256: Sha256PinSchema.optional(),
    storageTimeoutMs: z.number().int().min(500).max(30_000).optional(),
  })
  .strict();

export const S2_NODE_TOOL_SCHEMAS: Readonly<Record<S2NodeToolName, z.ZodTypeAny>> = Object.freeze({
  node_catalog: NodeCatalogArgsSchema,
  node_dispatch: NodeDispatchArgsSchema,
  node_adopt_proposal: NodeAdoptProposalArgsSchema,
});

export const S2_NODE_TOOL_DESCRIPTORS: Readonly<Record<S2NodeToolName, S2ToolDescriptor>> =
  buildS2NodeToolDescriptors(S2_NODE_TOOL_SCHEMAS);

const preDiscoveredExtraToolsByRunId = new Map<string, readonly S2ExecutableTool[]>();

export function registerPreDiscoveredRunExtraTools(runId: string, tools: readonly S2ExecutableTool[]): () => void {
  if (tools.length === 0) return () => {};
  preDiscoveredExtraToolsByRunId.set(runId, tools);
  return () => {
    preDiscoveredExtraToolsByRunId.delete(runId);
  };
}

export function getPreDiscoveredRunExtraTools(runId: string | null | undefined): readonly S2ExecutableTool[] {
  if (!runId) return [];
  return preDiscoveredExtraToolsByRunId.get(runId) ?? [];
}

function validateWithSchema<T>(
  toolName: string,
  schema: z.ZodType<T>,
  rawArgs: unknown,
): { readonly ok: true; readonly data: T } | { readonly ok: false; readonly error: string } {
  const parsed = schema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const loc = issue && issue.path.length > 0 ? ` at '${issue.path.join(".")}'` : "";
    return { ok: false, error: `Invalid arguments for ${toolName}${loc}: ${issue?.message ?? parsed.error.message}` };
  }
  return { ok: true, data: parsed.data };
}

export function getAuthorizedSpaceNodeTurnTools(params: {
  spaceId: string | null;
  isHuman: boolean;
  bot: Bot | null;
  allowFileWrite: boolean;
  allowedRights: readonly Right[];
  promptBundle?: S2PromptBundle;
}): TurnToolDefinition[] {
  if (!params.spaceId || !params.isHuman || params.bot !== null) return [];
  const rightSet = new Set(params.allowedRights);
  const out: TurnToolDefinition[] = [];
  for (const name of S2_NODE_TOOL_NAMES) {
    const d = S2_NODE_TOOL_DESCRIPTORS[name];
    if (!rightSet.has(d.requiredRight)) continue;
    if (d.requiresFileWrite && !params.allowFileWrite) continue;
    out.push({
      name: d.name,
      description: params.promptBundle?.toolPrompts[d.name]?.description?.trim() || d.description,
      parameters: d.parameters,
      tier: d.tier,
      priority: d.priority,
      requiresFileWrite: d.requiresFileWrite,
    });
  }
  return out;
}

function preValidateCrossDeviceDispatchBeforeSuspend(params: {
  deps: RouteSafeDaemonDeps;
  space: Space;
  request: NodeDispatchTaskBody;
  scrub: (s: string) => string;
}): { ok: true; hasWriteBack: boolean; summaryDetail: string } | { ok: false; error: string } {
  const { deps, space, request, scrub } = params;
  const rawOp = typeof request.payload.operation === "string" ? request.payload.operation : "";
  if (RESERVED_INTERNAL_STORAGE_TASK_KINDS.has(request.taskKind) || RESERVED_INTERNAL_STORAGE_TASK_KINDS.has(rawOp)) {
    return { ok: false, error: "ReservedInternalTaskKind: storage-node internal operations cannot be invoked directly" };
  }
  if (STAGED_SPACE_INPUTS_PAYLOAD_KEY in request.payload) {
    return { ok: false, error: `ReservedPayloadField: '${STAGED_SPACE_INPUTS_PAYLOAD_KEY}' is server-managed` };
  }
  const node = deps.store.nodes.getNode(request.nodeId);
  if (!node) return { ok: false, error: `NodeNotFound: '${scrub(request.nodeId)}'` };
  if (node.status !== "active") return { ok: false, error: `NodeNotActive: '${scrub(node.id)}' is '${node.status}'` };
  if (!node.allowedSpaceIds.includes(space.id)) {
    return { ok: false, error: `NodeNotAuthorizedForSpace: '${scrub(node.id)}' is not authorized for space '${space.id}'` };
  }
  if (node.capCeiling.maxEffectClass === "pure_read" && request.effectClass !== "pure_read") {
    return { ok: false, error: `NodeEffectCeilingExceeded: node '${scrub(node.id)}' ceiling is 'pure_read'` };
  }
  const fw = deps.getLeakFirewallForSpace(space.id);
  const verdict = fw.inspect(JSON.stringify(request.payload));
  if (verdict.action === "block") {
    return { ok: false, error: "SecretLeakBlocked: task payload blocked by OutboundLeakFirewall" };
  }

  const rawSpaceInput = request.payload[SPACE_INPUT_PAYLOAD_KEY];
  if (rawSpaceInput === undefined) {
    return { ok: true, hasWriteBack: false, summaryDetail: `${request.taskKind} on node '${scrub(node.name)}'` };
  }
  if (request.effectClass !== "pure_read") {
    return { ok: false, error: "StagedInputRequiresPureRead: staged Space original inputs require effectClass 'pure_read'" };
  }
  const resolvedKind = resolveRequestedStagedTaskKind(request.taskKind, request.payload);
  if (!resolvedKind) {
    return { ok: false, error: `UnsupportedStagedTaskKind: '${request.taskKind}' does not support spaceInput` };
  }
  for (const k of ["path", "leftPath", "rightPath"] as const) {
    if (request.payload[k] !== undefined) {
      return { ok: false, error: `ConflictingTaskPath: omit payload.${k} when providing spaceInput` };
    }
  }

  const localOnlyPaths = loadSpaceLocalOnlyPolicy(deps.envelopeStore, space).localOnlyPaths;
  if (resolvedKind === "diff_files") {
    const parsed = SpaceInputDiffSchema.safeParse(rawSpaceInput);
    if (!parsed.success) return { ok: false, error: `InvalidSpaceInput: ${parsed.error.issues[0]?.message ?? "invalid diff spaceInput"}` };
    const leftOrigin = parsed.data.leftSourceNodeId ?? parsed.data.sourceNodeId ?? null;
    const rightOrigin = parsed.data.rightSourceNodeId ?? parsed.data.sourceNodeId ?? null;
    const fLeft = checkLocalOnlyFence({ relativePath: parsed.data.leftPath, localOnlyPaths, targetNodeId: node.id, originStorageNodeId: leftOrigin });
    if (!fLeft.allowed) return { ok: false, error: fLeft.error };
    const fRight = checkLocalOnlyFence({ relativePath: parsed.data.rightPath, localOnlyPaths, targetNodeId: node.id, originStorageNodeId: rightOrigin });
    if (!fRight.allowed) return { ok: false, error: fRight.error };
    for (const sid of [leftOrigin, rightOrigin]) {
      if (!sid) continue;
      const sn = deps.store.nodes.getNode(sid);
      if (!sn || sn.status !== "active" || !sn.allowedSpaceIds.includes(space.id)) {
        return { ok: false, error: `StorageNodeUnavailable: '${scrub(sid)}' is not active/authorized for space '${space.id}'` };
      }
    }
    return {
      ok: true,
      hasWriteBack: Boolean(parsed.data.writeBack),
      summaryDetail: `diff_files ('${scrub(parsed.data.leftPath)}' vs '${scrub(parsed.data.rightPath)}') -> compute node '${scrub(node.name)}'`,
    };
  }

  const parsed = SpaceInputSingleSchema.safeParse(rawSpaceInput);
  if (!parsed.success) return { ok: false, error: `InvalidSpaceInput: ${parsed.error.issues[0]?.message ?? "invalid spaceInput"}` };
  if (parsed.data.writeBack?.mode === "replace_source" && resolvedKind !== "transform_text_artifact") {
    return { ok: false, error: "UnsupportedWriteBackMode: 'replace_source' requires taskKind 'transform_text_artifact'" };
  }
  if (parsed.data.writeBack?.mode === "create_derived_artifact") {
    const tCheck = validateSafeTargetRelativePath(parsed.data.writeBack.targetRelativePath);
    if (!tCheck.ok) return { ok: false, error: tCheck.error };
  }
  const fence = checkLocalOnlyFence({
    relativePath: parsed.data.path,
    localOnlyPaths,
    targetNodeId: node.id,
    originStorageNodeId: parsed.data.sourceNodeId ?? null,
  });
  if (!fence.allowed) return { ok: false, error: fence.error };
  if (parsed.data.sourceNodeId) {
    const sn = deps.store.nodes.getNode(parsed.data.sourceNodeId);
    if (!sn || sn.status !== "active" || !sn.allowedSpaceIds.includes(space.id)) {
      return { ok: false, error: `StorageNodeUnavailable: '${scrub(parsed.data.sourceNodeId)}' is not active/authorized for space '${space.id}'` };
    }
    if (parsed.data.writeBack && sn.capCeiling.maxEffectClass !== "reversible") {
      return { ok: false, error: `StorageNodeWriteBackCeilingExceeded: '${scrub(sn.id)}' does not permit write-back` };
    }
  }
  const originDesc = parsed.data.sourceNodeId ? `storage node '${scrub(parsed.data.sourceNodeId)}'` : "Space storage";
  return {
    ok: true,
    hasWriteBack: Boolean(parsed.data.writeBack),
    summaryDetail: `${resolvedKind} on '${scrub(parsed.data.path)}' from ${originDesc} -> compute node '${scrub(node.name)}'`,
  };
}

export function buildSpaceNodeS2Tools(params: {
  deps: RouteSafeDaemonDeps;
  auth: DaemonAuthContext;
  space: Space | null;
  bot?: Bot | null;
  runId: string | null;
  conversationId?: string | null;
  turnId?: string | null;
  capCeiling?: BotCapPreset;
  redactor?: OutputRedactor;
  onBeforeMutatingEffect?: (effectRef: string) => void;
}): readonly S2ExecutableTool[] {
  const { deps, space, bot } = params;
  if (!space || bot || !params.auth.isHuman || space.lifecycleState === "archived" || isSpaceCompartmentShredded(deps, space)) {
    return [];
  }
  const spaceRedactor = deps.getRedactorForSpace(space.id);
  const effectiveAuth = scopeAuthToSpace(params.auth, space);
  const scrub = (text: string): string => {
    const s1 = redactOutboundWireText(text, spaceRedactor, deps.redactor);
    return params.redactor && params.redactor !== spaceRedactor && params.redactor.size() > 0
      ? params.redactor.redactText(s1, { anonymous: true })
      : s1;
  };
  const scrubObj = (val: unknown): unknown => {
    const s1 = redactOutboundWireUnknown(val, spaceRedactor, deps.redactor);
    return params.redactor && params.redactor !== spaceRedactor && params.redactor.size() > 0
      ? JSON.parse(params.redactor.redactText(JSON.stringify(s1), { anonymous: true }))
      : s1;
  };
  const suspendConfirmationFiber = (cfg: {
    toolName: S2NodeToolName;
    callId: string;
    summary: string;
    unifiedDiffs: S2SuspendedFiberState["unifiedDiffs"];
    proposalKind: "node_dispatch" | "node_adopt_proposal";
    dispatchSpec?: S2NodeProposalRecord["dispatchSpec"];
    adoptSpec?: S2NodeProposalRecord["adoptSpec"];
  }): string => {
    assertArtifactsDirIntegrity(deps.dataDir, space.compartmentId);
    const fiberId = `fib_node_${crypto.randomBytes(8).toString("hex")}`;
    const ts = deps.nowMs();
    const epoch = deps.kernel.getAuthorityEpoch();
    const cleanSummary = scrub(cfg.summary).slice(0, 1000).trim() || `Confirm ${cfg.toolName}`;
    const sagaBackend = createS2BatchSagaBackend({
      deps, auth: effectiveAuth, ownerGrantEligible: false, space, actorId: deriveActorId(params.auth),
      runId: params.runId, redactor: spaceRedactor, leakFirewall: deps.getLeakFirewallForSpace(space.id),
    });
    const fiberState: S2SuspendedFiberState = S2SuspendedFiberStateSchema.parse({
      version: 1, fiberId, generation: 1, programHash: S2_CONFIRM_PROGRAM_HASH,
      spaceId: space.id, compartmentId: space.compartmentId, kind: "confirmation", batchId: null,
      toolName: cfg.toolName, pendingToolCallId: cfg.callId.trim().slice(0, 128) || null,
      conversationId: params.conversationId ?? null, turnId: params.turnId ?? null, hasResumeSnapshot: false,
      summary: cleanSummary, unifiedDiffs: cfg.unifiedDiffs, authorityEpoch: epoch,
      mandateFingerprint: computeSpaceMandateFingerprint(deps.store, space.id), status: "suspended",
      ownership: { ownerSpaceId: space.id, ownerBotId: null, runId: params.runId },
      createdAtMs: ts, updatedAtMs: ts,
    });
    params.onBeforeMutatingEffect?.(`fiber:${fiberId}`);
    deps.kernel.suspendFiber(fiberId, 1, S2_CONFIRM_PROGRAM_HASH);
    sagaBackend.saveSuspendedFiber(fiberState);
    saveNodeProposalRecord(deps.envelopeStore, {
      version: 1, fiberId, spaceId: space.id, compartmentId: space.compartmentId,
      proposalKind: cfg.proposalKind, status: "pending", summary: cleanSummary, createdAtMs: ts, updatedAtMs: ts,
      ...(cfg.dispatchSpec ? { dispatchSpec: cfg.dispatchSpec } : {}),
      ...(cfg.adoptSpec ? { adoptSpec: cfg.adoptSpec } : {}),
    });
    sagaBackend.emitDaemonEvent?.("s2.fiber_suspended", {
      spaceId: space.id, fiberId, batchId: null, kind: "confirmation",
      toolName: cfg.toolName, proposalKind: cfg.proposalKind, summary: cleanSummary,
    });
    return fiberId;
  };

  const nodeCatalogTool: S2ExecutableTool = {
    descriptor: S2_NODE_TOOL_DESCRIPTORS.node_catalog,
    validateArgs: (raw) => validateWithSchema("node_catalog", NodeCatalogArgsSchema, raw),
    async execute(rawArgs, invCtx: S2ToolInvocationContext) {
      if (invCtx.signal.aborted) throw new Error("S2Aborted");
      if (isSpaceCompartmentShredded(deps, space)) {
        return { ok: false, deniedError: "CompartmentShredded: Space compartment was crypto-shredded" };
      }
      const args = NodeCatalogArgsSchema.parse(rawArgs ?? {});
      const spaceNodes = deps.store.nodes.listNodes({ spaceId: space.id, includeRevoked: args.includeRevoked });
      const rawLeases = args.includeLeases ? deps.store.nodes.listLeases({ spaceId: space.id }).slice(0, args.leaseLimit) : [];
      const storageRoleNodeIds = new Set<string>();
      const computeRoleNodeIds = new Set<string>();
      const recentLeases = rawLeases.map((l) => {
        const bindingLoaded = loadStagedLeaseInputBinding(deps.envelopeStore, space.compartmentId, l.leaseId);
        const binding = bindingLoaded.exists && bindingLoaded.ok ? bindingLoaded.binding : null;
        if (binding) {
          computeRoleNodeIds.add(l.nodeId);
          if (binding.sourceOrigin?.kind === "storage_node") storageRoleNodeIds.add(binding.sourceOrigin.storageNodeId);
          for (const s of binding.sources) {
            if (s.storageNodeId) storageRoleNodeIds.add(s.storageNodeId);
          }
        }
        const adopted = loadStagedAdoptionReceipt(deps.envelopeStore, space.compartmentId, l.leaseId);
        return {
          leaseId: l.leaseId,
          nodeId: l.nodeId,
          status: l.status,
          fencingToken: l.fencingToken,
          authorityEpoch: l.authorityEpoch,
          leaseExpiresAtMs: l.leaseExpiresAtMs,
          resultDigestSha256: l.resultDigestSha256,
          hasResult: Boolean(l.artifactRelPath),
          ...(binding ? { taskKind: binding.taskKind, hasWriteBackProposal: Boolean(binding.writeBack) } : {}),
          ...(adopted.exists && adopted.ok ? { adoptionStatus: adopted.receipt.status } : {}),
        };
      });

      const nodes = spaceNodes.map((n) => {
        const directConnected = deps.nodeHub.isDirectNodeConnected(n.id);
        const relayState = n.relayUrl ? deps.nodeHub.getRelayTakeoverState(n.relayUrl) : null;
        return {
          nodeId: n.id, name: scrub(n.name), status: n.status, transportMode: n.transportMode,
          connection: {
            directConnected, relayConfigured: Boolean(n.relayUrl), relaySessionState: relayState?.state ?? null,
            reachable: n.status === "active" && (n.transportMode === "direct_private" ? directConnected : Boolean(n.relayUrl)),
          },
          capCeiling: {
            maxEffectClass: n.capCeiling.maxEffectClass, maxRuntimeMs: n.capCeiling.maxRuntimeMs,
            maxCostUsdPerTask: n.capCeiling.maxCostUsdPerTask,
          },
          roles: {
            supportsWriteBack: n.capCeiling.maxEffectClass === "reversible",
            observedStorageRole: storageRoleNodeIds.has(n.id), observedComputeRole: computeRoleNodeIds.has(n.id),
          },
          lastHeartbeatMs: n.lastHeartbeatMs,
        };
      });
      const localOnlyPolicy = loadSpaceLocalOnlyPolicy(deps.envelopeStore, space);
      return {
        ok: true, suspendedFiberId: null,
        output: {
          spaceId: space.id, localMountedFolderCount: space.mountedFolders.length,
          localOnlyPaths: localOnlyPolicy.localOnlyPaths.map((p) => scrub(p)),
          nodeCount: nodes.length, nodes, ...(args.includeLeases ? { recentLeases } : {}),
        },
      };
    },
  };

  const nodeDispatchTool: S2ExecutableTool & { readonly handlesTaintedExternal2PC: true } = {
    descriptor: S2_NODE_TOOL_DESCRIPTORS.node_dispatch,
    handlesTaintedExternal2PC: true,
    validateArgs: (raw) => validateWithSchema("node_dispatch", NodeDispatchArgsSchema, raw),
    async execute(rawArgs, invCtx: S2ToolInvocationContext, env?: S2ToolRuntimeEnv): Promise<S2ExecutableToolOutcome> {
      if (invCtx.signal.aborted) throw new Error("S2Aborted");
      if (isSpaceCompartmentShredded(deps, space)) {
        return { ok: false, deniedError: "CompartmentShredded: Space compartment was crypto-shredded" };
      }
      const args = NodeDispatchArgsSchema.parse(rawArgs ?? {});
      const mergedPayload: Record<string, unknown> = {
        ...args.payload,
        ...(args.spaceInput !== undefined ? { [SPACE_INPUT_PAYLOAD_KEY]: args.spaceInput } : {}),
      };
      const request: NodeDispatchTaskBody = NodeDispatchTaskBodySchema.parse({
        nodeId: args.nodeId,
        taskKind: args.taskKind,
        effectClass: args.effectClass,
        payload: mergedPayload,
        leaseTtlMs: args.leaseTtlMs,
      });

      const preCheck = preValidateCrossDeviceDispatchBeforeSuspend({ deps, space, request, scrub });
      if (!preCheck.ok) {
        if (preCheck.error.startsWith("SourcePinnedLocalOnly:") || preCheck.error.startsWith("NodeNotAuthorized") || preCheck.error.startsWith("SecretLeakBlocked:")) {
          return { ok: false, deniedError: preCheck.error };
        }
        throw new Error(preCheck.error);
      }

      const hasSpaceInput = SPACE_INPUT_PAYLOAD_KEY in request.payload && request.payload[SPACE_INPUT_PAYLOAD_KEY] !== undefined;
      const isTainted = env?.taintRef?.current.integrity === "external_untrusted";
      const requiresHumanConfirmation =
        hasSpaceInput || preCheck.hasWriteBack || args.autoAdopt || request.effectClass !== "pure_read" || isTainted;

      if (!requiresHumanConfirmation) {
        const dispatched = await executeGovernedSpaceNodeDispatch({
          deps,
          auth: effectiveAuth,
          space,
          request,
        });
        if (!dispatched.ok) {
          const errMsg = String(dispatched.body.message ?? dispatched.body.error ?? "NodeDispatchFailed");
          if (dispatched.status === 403 || dispatched.status === 422) return { ok: false, deniedError: scrub(errMsg) };
          throw new Error(scrub(errMsg));
        }
        if (!args.waitForResult) {
          const initStatus = String((dispatched.body.lease as { status?: string } | undefined)?.status ?? "leased");
          return {
            ok: true,
            suspendedFiberId: null,
            output: scrubObj({
              ok: true,
              dispatched: true,
              completed: false,
              inFlight: true,
              status: "dispatched",
              leaseStatus: initStatus,
              ...dispatched.body,
            }),
          };
        }
        const settledResult = await waitForDispatchedNodeLeaseResult({
          deps,
          space,
          leaseId: dispatched.leaseId,
          waitMs: args.waitTimeoutMs,
        });
        if (!settledResult.settled) {
          return {
            ok: false,
            deniedError: JSON.stringify(
              scrubObj({
                ok: false,
                error: "NodeWaitTimeout",
                message: `Lease '${dispatched.leaseId}' is still '${settledResult.status}' after ${args.waitTimeoutMs}ms; do NOT re-dispatch`,
                dispatched: true,
                completed: false,
                inFlight: true,
                timedOut: true,
                doNotRedispatch: true,
                status: "timed_out",
                leaseStatus: settledResult.status,
                ...dispatched.body,
              }),
            ),
          };
        }
        const directResObj = isPlainObject(settledResult.result) ? settledResult.result : null;
        if (settledResult.status !== "completed" || directResObj?.ok === false) {
          const errDetail =
            typeof directResObj?.error === "string" && directResObj.error.trim().length > 0
              ? directResObj.error.trim()
              : settledResult.status === "fenced_revoked"
                ? "NodeLeaseFencedRevoked"
                : `NodeTaskFailed_${settledResult.status}`;
          return {
            ok: false,
            deniedError: JSON.stringify(
              scrubObj({
                ok: false,
                error: errDetail,
                dispatched: true,
                completed: false,
                computeSucceeded: false,
                doNotRedispatch: true,
                status: settledResult.status,
                leaseStatus: settledResult.status,
                ...dispatched.body,
                ...(settledResult.result !== undefined ? { result: settledResult.result } : {}),
              }),
            ),
          };
        }
        return {
          ok: true,
          suspendedFiberId: null,
          output: scrubObj({
            ok: true,
            dispatched: true,
            completed: true,
            computeSucceeded: true,
            status: "completed",
            leaseStatus: "completed",
            ...dispatched.body,
            ...(settledResult.result !== undefined ? { result: settledResult.result } : {}),
          }),
        };
      }

      const summary =
        args.summary?.trim() ||
        `Authorize cross-node ${args.autoAdopt && preCheck.hasWriteBack ? "compute + write-back" : "original transfer & compute"}: ${preCheck.summaryDetail}`;
      const fiberId = suspendConfirmationFiber({
        toolName: "node_dispatch",
        callId: invCtx.callId,
        summary,
        unifiedDiffs: [],
        proposalKind: "node_dispatch",
        dispatchSpec: {
          request,
          waitForResult: args.waitForResult,
          waitTimeoutMs: args.waitTimeoutMs,
          autoAdopt: args.autoAdopt && preCheck.hasWriteBack,
        },
      });
      return {
        ok: true, suspendedFiberId: fiberId,
        output: {
          status: "suspended", kind: "confirmation", proposalKind: "node_dispatch", fiberId,
          nodeId: request.nodeId, taskKind: request.taskKind, hasSpaceInput,
          autoAdopt: args.autoAdopt && preCheck.hasWriteBack, summary: scrub(summary),
        },
      };
    },
  };

  const nodeAdoptTool: S2ExecutableTool & { readonly handlesTaintedExternal2PC: true } = {
    descriptor: S2_NODE_TOOL_DESCRIPTORS.node_adopt_proposal,
    handlesTaintedExternal2PC: true,
    validateArgs: (raw) => validateWithSchema("node_adopt_proposal", NodeAdoptProposalArgsSchema, raw),
    async execute(rawArgs, invCtx: S2ToolInvocationContext): Promise<S2ExecutableToolOutcome> {
      if (invCtx.signal.aborted) throw new Error("S2Aborted");
      if (isSpaceCompartmentShredded(deps, space)) {
        return { ok: false, deniedError: "CompartmentShredded: Space compartment was crypto-shredded" };
      }
      const args = NodeAdoptProposalArgsSchema.parse(rawArgs ?? {});
      const lease = deps.store.nodes.getLease(args.leaseId);
      if (!lease || lease.spaceId !== space.id) throw new Error(`LeaseNotFound: '${args.leaseId}'`);
      if (lease.status !== "completed" || !lease.artifactRelPath) {
        throw new Error(`LeaseNotAdoptable: lease '${args.leaseId}' status is '${lease.status}'`);
      }
      const prior = loadStagedAdoptionReceipt(deps.envelopeStore, space.compartmentId, lease.leaseId);
      if (prior.exists) {
        throw new Error(`LeaseAlreadyAdopted: lease '${args.leaseId}' already has an adoption receipt`);
      }
      const loadedBinding = loadStagedLeaseInputBinding(deps.envelopeStore, space.compartmentId, lease.leaseId);
      if (!loadedBinding.exists || !loadedBinding.ok || !loadedBinding.binding.writeBack) {
        return {
          ok: false,
          deniedError: `WriteBackNotAuthorized: lease '${args.leaseId}' has no authorized writeBack binding`,
        };
      }
      const binding = loadedBinding.binding;
      const wb = binding.writeBack!;
      const storedResult = deps.envelopeStore.loadCompartmentArtifact<Record<string, unknown>>(space.compartmentId, "nodes", lease.leaseId);
      if (!isPlainObject(storedResult) || storedResult.ok !== true || !isPlainObject(storedResult.output)) {
        throw new Error(`LeaseResultUnavailable: lease '${args.leaseId}' has no adoptable output`);
      }
      const out = storedResult.output;
      const integrity = verifyArtifactIntegrityFields(out, lease.nodeId);
      if (!integrity.ok) throw new Error(integrity.error);

      let proposedSha256: string;
      let proposedBytes: number;
      let unifiedDiff: string;
      let candidateText: string;
      if (binding.taskKind === "transform_text_artifact") {
        const verified = verifyTransformArtifactProposal(out.artifact as Record<string, unknown>, binding.sources[0]!);
        if (!verified.ok) throw new Error(verified.error);
        candidateText = verified.proposedContent;
        proposedSha256 = verified.proposedSha256;
        proposedBytes = verified.proposedBytes;
        const artDiff = (out.artifact as Record<string, unknown>).unifiedDiff;
        unifiedDiff =
          typeof artDiff === "string" && artDiff.trim().length > 0
            ? artDiff
            : createTwoFilesPatch(wb.targetRelativePath, wb.targetRelativePath, "", candidateText, "", "", { context: 3 });
      } else {
        candidateText = `${JSON.stringify(out.artifact, null, 2)}\n`;
        const buf = Buffer.from(candidateText, "utf8");
        proposedSha256 = crypto.createHash("sha256").update(buf).digest("hex");
        proposedBytes = buf.byteLength;
        unifiedDiff = createTwoFilesPatch(wb.targetRelativePath, wb.targetRelativePath, "", candidateText, "", "", { context: 3 });
      }

      const fw = deps.getLeakFirewallForSpace(space.id);
      if (fw.inspect(`${wb.targetRelativePath}\n${candidateText}`).action === "block") {
        return { ok: false, deniedError: "SecretLeakBlocked: proposed write-back content blocked by OutboundLeakFirewall" };
      }

      const adoptBody: AdoptNodeLeaseBody = AdoptNodeLeaseBodySchema.parse({
        expectedResultDigestSha256: args.expectedResultDigestSha256 ?? lease.resultDigestSha256 ?? undefined,
        expectedSourceSha256: args.expectedSourceSha256 ?? binding.sources[0]!.sha256,
        expectedProposedSha256: args.expectedProposedSha256 ?? proposedSha256,
        ...(args.storageTimeoutMs !== undefined ? { storageTimeoutMs: args.storageTimeoutMs } : {}),
      });
      const summary =
        args.summary?.trim() ||
        `Approve write-back (${wb.mode}) to '${scrub(wb.targetRelativePath)}' from lease '${lease.leaseId}'`;
      const safeDiff = scrub(unifiedDiff);
      const fiberId = suspendConfirmationFiber({
        toolName: "node_adopt_proposal", callId: invCtx.callId, summary,
        unifiedDiffs: [{ target: scrub(wb.targetRelativePath), diff: safeDiff }],
        proposalKind: "node_adopt_proposal",
        adoptSpec: {
          leaseId: lease.leaseId, body: adoptBody, targetRelativePath: wb.targetRelativePath,
          writeBackMode: wb.mode, sourceSha256: binding.sources[0]!.sha256, proposedSha256, proposedBytes,
        },
      });
      return {
        ok: true, suspendedFiberId: fiberId,
        output: {
          status: "suspended", kind: "confirmation", proposalKind: "node_adopt_proposal", fiberId,
          leaseId: lease.leaseId, targetRelativePath: scrub(wb.targetRelativePath), writeBackMode: wb.mode,
          proposedSha256, proposedBytes,
          unifiedDiffs: [{ target: scrub(wb.targetRelativePath), diff: safeDiff }],
          summary: scrub(summary),
        },
      };
    },
  };

  return [nodeCatalogTool, nodeDispatchTool, nodeAdoptTool];
}

export function registerSpaceNodeToolsOnResumeRegistry(params: {
  registry: S2ToolRegistry;
  deps: RouteSafeDaemonDeps;
  auth: DaemonAuthContext;
  space: Space;
  bot: Bot | null;
  runId: string;
  conversationId: string | null;
  turnId: string | null;
  capCeiling: BotCapPreset;
  redactor: OutputRedactor;
  onBeforeMutatingEffect: (effectRef: string) => void;
}): void {
  if (!params.deps.store.nodes.listNodes().some((n) => n.allowedSpaceIds.includes(params.space.id))) return;
  const tools = buildSpaceNodeS2Tools(params);
  if (tools.length > 0) params.registry.registerMany(tools);
}

function attachBackendExtraToolsToStepRequest(stepReq: ExecutorStepRequest): ExecutorStepRequest {
  const extraRaw = stepReq.s2Backend?.extraTools;
  const extraTools = Array.isArray(extraRaw) ? (extraRaw as readonly S2ExecutableTool[]) : [];
  if (extraTools.length === 0 || !stepReq.s2ToolRegistry) return stepReq;
  for (const t of extraTools) {
    if (!stepReq.s2ToolRegistry.has(t.descriptor.name)) {
      stepReq.s2ToolRegistry.register(t);
    }
  }
  return stepReq;
}

export function withSpaceNodeToolsDeps(deps: RouteSafeDaemonDeps): RouteSafeDaemonDeps {
  const baseRegistry: ExecutorRegistry = deps.executorRegistry;
  const wrapS2Adapter = (s2Adapter: ExecutorPort): ExecutorPort => ({
    capabilities: s2Adapter.capabilities,
    recordsSpendDirectly: s2Adapter.recordsSpendDirectly,
    isAvailable: () => s2Adapter.isAvailable(),
    async executeStep(rawReq: ExecutorStepRequest) {
      return s2Adapter.executeStep(attachBackendExtraToolsToStepRequest(rawReq));
    },
  });

  const wrappedRegistry = Object.create(baseRegistry) as ExecutorRegistry;
  wrappedRegistry.register = (p: ExecutorPort) => baseRegistry.register(p);
  wrappedRegistry.resolve = (harness: string) => {
    const found = baseRegistry.resolve(harness);
    return found && found.capabilities.harness === "s2" ? wrapS2Adapter(found) : found;
  };
  wrappedRegistry.getExact = (harness: string) => {
    const found = baseRegistry.getExact(harness);
    return found && found.capabilities.harness === "s2" ? wrapS2Adapter(found) : found;
  };
  wrappedRegistry.listCapabilities = () => baseRegistry.listCapabilities();
  return { ...deps, executorRegistry: wrappedRegistry };
}
