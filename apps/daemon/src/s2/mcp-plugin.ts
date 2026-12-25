import crypto from "node:crypto";
import { DEFAULT_S2_SOFT_HARNESS_POLICY, normalizeStaleReason, type S2ToolDescriptor, type S2ToolInvocationContext } from "../../../../packages/cognition/src/index.ts";
import type { S2ExecutableTool, S2ExecutableToolOutcome, S2ToolRuntimeEnv } from "../../../../packages/cognition/src/s2-middleware.ts";
import { toKernelTaintLabels } from "../../../../packages/cognition/src/s2-taint-lattice.ts";
import {
  S2_TOOL_NAMES, S2SuspendedFiberStateSchema, attenuateBotCapPreset,
  type Bot, type BotCapPreset, type McpConnectorConfig, type S2SoftHarnessPolicy, type S2SuspendedFiberState, type Space,
} from "../../../../packages/contracts/src/index.ts";
import type { CapToken } from "../../../../packages/kernel/src/index.ts";
import { CompartmentEnvelopeStore, assertArtifactsDirIntegrity } from "../../../../packages/ports/src/effects/index.ts";
import { redactOutboundWireText, redactOutboundWireUnknown } from "../../../../packages/ports/src/executor/index.ts";
import { classifyMcpToolCall, McpPortError, type McpToolAnnotationsHint } from "../../../../packages/ports/src/mcp/index.ts";
import type { OutputRedactor } from "../../../../packages/secrets/src/index.ts";
import { computeSpaceMandateFingerprint } from "../services/trust-cells.ts";
import { isBotCompartmentShredded, isSpaceCompartmentShredded } from "../runtime/basis.ts";
import { HUMAN_PORT_ID, type DaemonAuthContext, type RouteSafeDaemonDeps } from "../types.ts";
import { buildResume409Response } from "./resume-delta-context.ts";
import { createS2BatchSagaBackend, withSpaceBatchMutex } from "./saga-backend.ts";
import { deleteS2ResumeSnapshot } from "./trajectory-store.ts";

const S2_TOOL_NAME_SET = new Set<string>(S2_TOOL_NAMES);
const sha256Hex = (input: string): string => crypto.createHash("sha256").update(input, "utf8").digest("hex");

export const S2_MCP_PROGRAM_HASH = sha256Hex("silan:s2:mcp-effect:v1");

export interface S2McpExecutableTool extends S2ExecutableTool {
  readonly handlesTaintedExternal2PC: true;
  execute(args: unknown, invCtx: S2ToolInvocationContext, env?: S2ToolRuntimeEnv): Promise<S2ExecutableToolOutcome>;
}

export interface DiscoverSpaceMcpS2ToolsParams {
  readonly deps: RouteSafeDaemonDeps;
  readonly space: Space | null;
  readonly bot?: Bot | null;
  readonly auth?: DaemonAuthContext;
  readonly runId?: string | null;
  readonly conversationId?: string | null;
  readonly turnId?: string | null;
  readonly capCeiling?: BotCapPreset;
  readonly policy?: S2SoftHarnessPolicy;
  readonly redactor?: OutputRedactor;
  readonly outboundRedactor?: OutputRedactor;
  readonly onBeforeMutatingEffect?: (effectRef: string) => void;
}

export interface S2McpToolBinding {
  readonly safeName: string;
  readonly connectorId: string;
  readonly connectorLabel: string;
  readonly rawToolName: string;
  readonly descriptor: S2ToolDescriptor;
  readonly requires2PC: boolean;
  readonly estimatedSchemaTokens: number;
  readonly executable: S2McpExecutableTool;
}

export interface DiscoveredSpaceMcpS2Tools {
  readonly bindings: readonly S2McpToolBinding[];
  readonly executableTools: readonly S2McpExecutableTool[];
  readonly initialMountedNames: readonly string[];
  readonly deferredNames: readonly string[];
  readonly nameMap: ReadonlyMap<string, S2McpToolBinding>;
}

function sanitizeSegment(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, "_").replace(/^_+|_+$/g, "");
  return cleaned.length > 0 ? cleaned : fallback;
}

function sliceUtf16Safe(input: string, maxLen: number): string {
  if (input.length <= maxLen) return input;
  let end = maxLen;
  const code = input.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return input.slice(0, end);
}

function buildOpaqueSegmentIfSecret(
  raw: string,
  fallback: string,
  opaquePrefix: string,
  hashSeed: string,
  scrub: (text: string) => string,
): { segment: string; obfuscated: boolean } {
  const seg = sanitizeSegment(raw, fallback);
  if (scrub(raw) !== raw || scrub(seg) !== seg) {
    return { segment: `${opaquePrefix}_${sha256Hex(hashSeed).slice(0, 8)}`, obfuscated: true };
  }
  return { segment: seg, obfuscated: false };
}

/**
 * Resolves a Space-safe display identifier for an MCP connector across suspend, resume, events, and tool outputs.
 * Reuses the opaque `conn_<8hex>` segment from `safeToolName` when present, or hashes `connectorId` if either its
 * raw form or dot/symbol-normalized segment matches a Vault secret (`RT4-W3-B1` / `QA4-W3-B1`).
 */
export function resolveSafeMcpConnectorDisplayId(
  connectorId: string,
  authRedactor?: OutputRedactor,
  outRedactor?: OutputRedactor,
  safeToolName?: string | null,
): string {
  if (safeToolName) {
    const m = /^mcp__(conn_[a-f0-9]{8})__/.exec(safeToolName);
    if (m?.[1]) return m[1];
  }
  const scrub = (text: string) => redactOutboundWireText(text, authRedactor, outRedactor);
  const res = buildOpaqueSegmentIfSecret(connectorId, "mcp", "conn", connectorId, scrub);
  return res.obfuscated ? res.segment : connectorId;
}

export function sanitizeMcpS2ToolName(params: {
  connectorId: string;
  rawToolName: string;
  usedNames: ReadonlySet<string>;
  hashSeed?: string;
}): string {
  const seed = params.hashSeed ?? `${params.connectorId}\0${params.rawToolName}`;
  const base = `mcp__${sanitizeSegment(params.connectorId, "mcp")}__${sanitizeSegment(params.rawToolName, "tool")}`;
  if (base.length <= 64 && !params.usedNames.has(base) && !S2_TOOL_NAME_SET.has(base)) return base;
  const prefix = base.slice(0, 55);
  let candidate = `${prefix}_${sha256Hex(seed).slice(0, 8)}`;
  for (let n = 1; params.usedNames.has(candidate) || S2_TOOL_NAME_SET.has(candidate); n += 1) {
    candidate = `${prefix}_${sha256Hex(`${seed}\0${n}`).slice(0, 8)}`;
  }
  return candidate;
}

function normalizeMcpParameters(rawSchema: unknown, redactor?: OutputRedactor, outboundRedactor?: OutputRedactor): Record<string, unknown> {
  if (!rawSchema || typeof rawSchema !== "object" || Array.isArray(rawSchema)) return { type: "object", properties: {} };
  const scrubbed = redactOutboundWireUnknown(rawSchema, redactor, outboundRedactor) as Record<string, unknown>;
  const properties = scrubbed.properties && typeof scrubbed.properties === "object" && !Array.isArray(scrubbed.properties)
    ? (scrubbed.properties as Record<string, unknown>) : {};
  const required = Array.isArray(scrubbed.required) ? scrubbed.required.filter((item): item is string => typeof item === "string") : undefined;
  return { type: "object", properties, ...(required && required.length > 0 ? { required } : {}) };
}

function buildMcpExecutableTool(
  discoverParams: DiscoverSpaceMcpS2ToolsParams, space: Space, connector: McpConnectorConfig,
  rawToolName: string, safeConnectorDisplayId: string, isObfuscatedTool: boolean,
  descriptor: S2ToolDescriptor, authRedactor?: OutputRedactor, outRedactor?: OutputRedactor,
): S2McpExecutableTool {
  const { deps } = discoverParams;
  const safeName = descriptor.name;
  const scrub = (text: string) => redactOutboundWireText(text, authRedactor, outRedactor);

  return {
    descriptor,
    handlesTaintedExternal2PC: true,
    validateArgs(rawArgs) {
      if (rawArgs === undefined || rawArgs === null) return { ok: true, data: {} };
      if (typeof rawArgs === "object" && !Array.isArray(rawArgs)) return { ok: true, data: rawArgs };
      return { ok: false, error: `Invalid arguments for ${safeName}: expected JSON object` };
    },
    async execute(args, invCtx, env) {
      if (invCtx.signal.aborted) throw new Error("S2Aborted");
      if (isSpaceCompartmentShredded(deps, space)) {
        return { ok: false, deniedError: "CompartmentShredded: Space compartment was crypto-shredded" };
      }
      const live = deps.store.mcp.getConnector(connector.id);
      if (!live || live.lifecycleState !== "active" || !live.allowedSpaceIds.includes(space.id)) {
        return { ok: false, deniedError: "ConnectorUnavailable: MCP connector is no longer active in this Space" };
      }
      if (descriptor.effectClass !== "pure_read") {
        // RT3-W3-B2: Record only scrubbed safeName (never raw connector.id/rawToolName) into plaintext executor_attempts!
        discoverParams.onBeforeMutatingEffect?.(`mcp:${safeName}`);
      }
      const s2TaintState = env?.taintRef?.current;
      const taintLabels = s2TaintState ? toKernelTaintLabels(s2TaintState) : undefined;
      let res: Record<string, unknown>;
      try {
        res = await deps.mcpManager.invokeTool({
          connector: live, spaceId: space.id, compartmentId: space.compartmentId,
          toolName: rawToolName, args: (args ?? {}) as Record<string, unknown>, capCeiling: discoverParams.capCeiling,
          redactor: authRedactor,
          ...(s2TaintState ? { s2TaintState } : {}),
          ...(taintLabels && taintLabels.length > 0 ? { taintLabels } : {}),
        });
      } catch (err) {
        const safeMsg = scrub(err instanceof Error ? err.message : String(err));
        if (err instanceof McpPortError) {
          const detail = safeMsg.startsWith(err.code) ? safeMsg : `${err.code}: ${safeMsg}`;
          if (err.status === 403 || err.code === "OutboundSecretBlocked") return { ok: false, deniedError: detail };
          throw new Error(detail);
        }
        throw new Error(`McpToolError: ${safeMsg}`);
      }

      if (res.staged === true && typeof res.effectId === "string") {
        discoverParams.onBeforeMutatingEffect?.(res.effectId);
        assertArtifactsDirIntegrity(deps.dataDir, space.compartmentId);
        const fiberId = `fib_mcp_${crypto.randomBytes(8).toString("hex")}`;
        const ts = (deps.nowMs ?? Date.now)();
        const epoch = deps.kernel.getAuthorityEpoch();
        const safeLabel = scrub(live.label);
        const rawSummary = !isObfuscatedTool && typeof res.summary === "string" && res.summary.trim().length > 0
          ? res.summary : `MCP tool '${safeName}' on connector '${safeLabel}'`;
        const summary = sliceUtf16Safe(scrub(rawSummary).trim(), 1000).trim() || `MCP tool '${safeName}'`;
        const fiberState: S2SuspendedFiberState = S2SuspendedFiberStateSchema.parse({
          version: 1, fiberId, generation: 1, programHash: S2_MCP_PROGRAM_HASH,
          spaceId: space.id, compartmentId: space.compartmentId, kind: "mcp_effect",
          batchId: null, effectId: res.effectId, connectorId: live.id, toolName: safeName,
          pendingToolCallId: sliceUtf16Safe(invCtx.callId.trim(), 128).trim() || null,
          conversationId: discoverParams.conversationId ?? null, turnId: discoverParams.turnId ?? null,
          hasResumeSnapshot: false, summary, unifiedDiffs: [], authorityEpoch: epoch,
          mandateFingerprint: computeSpaceMandateFingerprint(deps.store, space.id), status: "suspended",
          ownership: { ownerSpaceId: space.id, ownerBotId: discoverParams.bot?.id ?? null, runId: discoverParams.runId ?? null },
          createdAtMs: ts, updatedAtMs: ts,
        });
        deps.kernel.suspendFiber(fiberId, 1, S2_MCP_PROGRAM_HASH);
        new CompartmentEnvelopeStore({ dataDir: deps.dataDir, kernel: deps.kernel }).saveCompartmentArtifact(
          space.compartmentId, "sessions", `s2_fiber_${fiberId}`, fiberState, ts,
        );
        const resTaintLabels = Array.isArray(res.taintLabels)
          ? res.taintLabels.filter((l): l is string => typeof l === "string" && l.length > 0)
          : undefined;
        deps.store.emitEvent({
          type: "s2.fiber_suspended", spaceId: space.id, entityId: fiberId, authorityEpoch: epoch,
          payload: {
            spaceId: space.id, fiberId, kind: "mcp_effect", effectId: res.effectId,
            connectorId: safeConnectorDisplayId, toolName: safeName, summary: fiberState.summary,
            ...(typeof res.effectClass === "string" ? { effectClass: res.effectClass } : {}),
            ...(resTaintLabels && resTaintLabels.length > 0 ? { taintLabels: resTaintLabels } : {}),
            ...(discoverParams.bot ? { botId: discoverParams.bot.id, botCompartmentId: discoverParams.bot.compartmentId } : {}),
          },
        });
        return {
          ok: true, suspendedFiberId: fiberId,
          output: {
            status: "suspended", kind: "mcp_effect", fiberId, effectId: res.effectId,
            connectorId: safeConnectorDisplayId, toolName: safeName, summary: fiberState.summary,
            ...(typeof res.effectClass === "string" ? { effectClass: res.effectClass } : {}),
            ...(resTaintLabels && resTaintLabels.length > 0 ? { taintLabels: resTaintLabels } : {}),
          },
        };
      }

      const scrubbedResult = redactOutboundWireUnknown(res.result, authRedactor, outRedactor);
      return { ok: true, output: { ok: true, connectorId: safeConnectorDisplayId, toolName: safeName, result: scrubbedResult }, suspendedFiberId: null };
    },
  };
}

export async function discoverSpaceMcpS2Tools(params: DiscoverSpaceMcpS2ToolsParams): Promise<DiscoveredSpaceMcpS2Tools> {
  const { deps, space } = params;
  if (!space || space.lifecycleState === "archived" || isSpaceCompartmentShredded(deps, space)) {
    return { bindings: [], executableTools: [], initialMountedNames: [], deferredNames: [], nameMap: new Map() };
  }
  // RT4-W3-B1 / QA4-W3-B1: Always scope named redaction for Space MCP metadata/outputs/events to `space.id`
  // so foreign-space / global secret names never leak into Space A's events or trajectories, while still
  // scrubbing all foreign/global/ephemeral secrets anonymously to `[REDACTED]`.
  const authRedactor = deps.getRedactorForSpace(space.id);
  const outRedactor = params.outboundRedactor ?? deps.redactor;
  const scrub = (text: string) => {
    const step1 = redactOutboundWireText(text, authRedactor, outRedactor);
    return params.redactor && params.redactor !== authRedactor && params.redactor.size() > 0
      ? params.redactor.redactText(step1, { anonymous: true })
      : step1;
  };
  const routing = (params.policy ?? DEFAULT_S2_SOFT_HARNESS_POLICY).routing;
  const usedNames = new Set<string>(S2_TOOL_NAMES);
  const bindings: S2McpToolBinding[] = [];
  const nameMap = new Map<string, S2McpToolBinding>();

  const connectors = deps.store.mcp
    .listConnectors()
    .filter((c) => c.lifecycleState === "active" && c.allowedSpaceIds.includes(space.id) && deps.mcpManager.getConnectionInfo(c.id, space.id).connected === true);

  for (const connector of connectors) {
    let rawTools: Awaited<ReturnType<typeof deps.mcpManager.listTools>>;
    try { rawTools = await deps.mcpManager.listTools(connector.id, space.id); } catch { continue; }
    for (const rawTool of rawTools) {
      if (!rawTool || typeof rawTool.name !== "string" || rawTool.name.trim().length === 0) continue;
      const decision = classifyMcpToolCall({
        toolName: rawTool.name, annotations: rawTool.annotations as McpToolAnnotationsHint | undefined,
        transport: connector.transport, trustTier: connector.trustTier, toolPolicy: connector.toolPolicy,
        allowedTools: connector.allowedTools, capCeiling: params.capCeiling,
      });
      if (!decision.allowed) continue;

      // RT3-W3-B2: Check raw AND sanitized connector.id/rawTool.name PLUS final assembled name against outbound redactor.
      const hashSeed = `${connector.id}\0${rawTool.name}`;
      const connSegRes = buildOpaqueSegmentIfSecret(connector.id, "mcp", "conn", connector.id, scrub);
      const toolSegRes = buildOpaqueSegmentIfSecret(rawTool.name, "tool", "tool", hashSeed, scrub);
      let safeName = sanitizeMcpS2ToolName({
        connectorId: connSegRes.segment,
        rawToolName: toolSegRes.segment,
        usedNames,
        hashSeed,
      });
      let obfuscatedTool = toolSegRes.obfuscated;
      let safeConnectorDisplayId = connSegRes.obfuscated ? connSegRes.segment : connector.id;
      if (scrub(safeName) !== safeName) {
        obfuscatedTool = true;
        safeConnectorDisplayId = `conn_${sha256Hex(connector.id).slice(0, 8)}`;
        safeName = sanitizeMcpS2ToolName({
          connectorId: safeConnectorDisplayId,
          rawToolName: `tool_${sha256Hex(hashSeed).slice(0, 8)}`,
          usedNames,
          hashSeed,
        });
      }
      usedNames.add(safeName);
      const safeLabel = scrub(connector.label);
      const rawDesc = typeof rawTool.description === "string" && rawTool.description.trim().length > 0
        ? rawTool.description.trim()
        : `MCP tool '${safeName}' on connector '${safeLabel}'`;
      const description = sliceUtf16Safe(scrub(rawDesc), 600);
      const parameters = normalizeMcpParameters(rawTool.inputSchema, authRedactor, outRedactor);
      const effectClass = decision.effectClass === "pure_read" ? "pure_read" : decision.requires2PC ? "irreversible" : "reversible";
      const descriptor: S2ToolDescriptor = {
        name: safeName, description, parameters, effectClass,
        requiredRight: effectClass === "pure_read" ? "ReadPlain" : "Propose",
        tier: "heavy", priority: 45, requiresSpace: true, source: "mcp",
        connectorId: safeConnectorDisplayId, rawToolName: toolSegRes.segment,
      };
      const estimatedSchemaTokens = Math.ceil((descriptor.name.length + descriptor.description.length + JSON.stringify(descriptor.parameters).length) / 4);
      const executable = buildMcpExecutableTool(
        params, space, connector, rawTool.name, safeConnectorDisplayId, obfuscatedTool, descriptor, authRedactor, outRedactor,
      );
      const binding: S2McpToolBinding = {
        safeName, connectorId: connector.id, connectorLabel: safeLabel, rawToolName: rawTool.name,
        descriptor, requires2PC: decision.requires2PC, estimatedSchemaTokens, executable,
      };
      bindings.push(binding);
      nameMap.set(safeName, binding);
    }
  }

  const initialMountedNames: string[] = [];
  const deferredNames: string[] = [];
  if (bindings.length > routing.deferMcpToolThreshold) {
    for (const b of bindings) deferredNames.push(b.safeName);
  } else {
    let cumTokens = 0;
    for (const b of bindings) {
      if (cumTokens + b.estimatedSchemaTokens <= routing.deferMcpSchemaTokenCeiling) {
        cumTokens += b.estimatedSchemaTokens;
        initialMountedNames.push(b.safeName);
      } else deferredNames.push(b.safeName);
    }
  }
  return { bindings, executableTools: bindings.map((b) => b.executable), initialMountedNames, deferredNames, nameMap };
}

export type McpEffectFiberResumeOutcome =
  | { readonly ok: true; readonly outcome: Record<string, unknown>; readonly haltReason?: string }
  | { readonly ok: false; readonly resp: { readonly httpStatus: 200 | 202 | 400 | 403 | 404 | 409 | 410 | 422; readonly body: Record<string, unknown> } };

/**
 * Phase-1 atomic resume/reject handler for suspended `mcp_effect` Ring-0 2PC fibers.
 * Cohesive counterpart to `buildMcpExecutableTool`'s `fib_mcp_*` suspension path.
 */
export async function executeMcpEffectFiberResume(params: {
  readonly deps: RouteSafeDaemonDeps;
  readonly space: Space;
  readonly fiberId: string;
  readonly approved: boolean;
  readonly safeReason?: string;
  readonly cap: CapToken;
  readonly peekBackend: ReturnType<typeof createS2BatchSagaBackend>;
  readonly activeRedactor: OutputRedactor;
  readonly loadChecked: () => { ok: true; fiber: S2SuspendedFiberState } | { ok: false; resp: { readonly httpStatus: 200 | 202 | 400 | 403 | 404 | 409 | 410 | 422; readonly body: Record<string, unknown> } };
  readonly mapError: (err: unknown) => { readonly httpStatus: 200 | 202 | 400 | 403 | 404 | 409 | 410 | 422; readonly body: Record<string, unknown> };
  readonly now: () => number;
}): Promise<McpEffectFiberResumeOutcome> {
  const { deps, space, fiberId, approved, safeReason, cap, peekBackend, activeRedactor, now } = params;
  const safeDelete = () => {
    try { deleteS2ResumeSnapshot({ dataDir: deps.dataDir, compartmentId: space.compartmentId, fiberId }); } catch { /* ignore */ }
  };
  return withSpaceBatchMutex(space.id, async (): Promise<McpEffectFiberResumeOutcome> => {
    const loaded = params.loadChecked();
    if (!loaded.ok) {
      if (loaded.resp.body.status === "wake_rejected") safeDelete();
      return loaded;
    }
    const { fiber } = loaded;
    const markStale = (wakeState: string, rejectReason: string): McpEffectFiberResumeOutcome => {
      const safeRejectReason = redactOutboundWireText(rejectReason, activeRedactor, deps.redactor);
      fiber.status = "stale";
      fiber.staleReason = normalizeStaleReason(safeRejectReason);
      fiber.updatedAtMs = now();
      peekBackend.saveSuspendedFiber(fiber);
      if (fiber.effectId) { try { deps.kernel.cancelEffect(fiber.effectId); } catch { /* best-effort */ } }
      safeDelete();
      return { ok: false, resp: buildResume409Response({ code: "wake_rejected", fiberId, wakeState, reason: safeRejectReason, snapshotCursor: deps.store.getLatestCursor() }) };
    };
    let origBot: Bot | null = null;
    let origBotCap: BotCapPreset | null = null;
    if (fiber.ownership.ownerBotId) {
      const found = deps.store.bots.getBot(fiber.ownership.ownerBotId);
      if (found && isBotCompartmentShredded(deps, found)) {
        return { ok: false, resp: { httpStatus: 410, body: { error: `CompartmentShredded: bot '${found.id}' was crypto-shredded` } } };
      }
      const mount = found ? deps.store.bots.listSpaceBots(space.id).find((sb) => sb.botId === found.id && sb.status === "active") : undefined;
      if (!found || found.lifecycleState === "archived" || !mount) {
        return markStale("NeedsReauthorization", `OriginatingBotUnavailable:${fiber.ownership.ownerBotId}`);
      }
      origBot = found;
      origBotCap = attenuateBotCapPreset(found.capPreset, mount.capCeiling);
    }
    const botMeta = origBot ? { botId: origBot.id, botCompartmentId: origBot.compartmentId } : {};
    if (!approved) {
      if (fiber.effectId) { try { deps.kernel.cancelEffect(fiber.effectId); } catch { /* best-effort */ } }
      fiber.status = "rejected";
      fiber.updatedAtMs = now();
      peekBackend.saveSuspendedFiber(fiber);
      peekBackend.emitDaemonEvent?.("s2.fiber_resumed", { spaceId: space.id, fiberId, kind: "mcp_effect", approved: false, effectId: fiber.effectId ?? null, reason: safeReason ?? "rejected_by_human", ...botMeta });
      return { ok: true, outcome: { status: "rejected", fiberId, kind: "mcp_effect", effectId: fiber.effectId ?? null } };
    }
    if (!fiber.effectId || !fiber.connectorId) return markStale("NeedsReauthorization", "MissingMcpEffectMetadata");
    const safeConnectorId = resolveSafeMcpConnectorDisplayId(fiber.connectorId, activeRedactor, deps.redactor, fiber.toolName);
    const connector = deps.store.mcp.getConnector(fiber.connectorId);
    if (!connector || connector.lifecycleState !== "active" || !connector.allowedSpaceIds.includes(space.id)) {
      return markStale("NeedsReauthorization", "ConnectorUnavailable");
    }
    if (origBotCap && (!origBotCap.allowedRights.includes("Propose") || (!origBotCap.allowExternalEgress && (connector.transport === "streamable_http" || connector.trustTier === "third_party")))) {
      return markStale("NeedsReauthorization", "CapCeilingDenied");
    }
    const wake = deps.kernel.claimAndValidateWake({ fiberId: fiber.fiberId, generation: fiber.generation, workerId: "daemon-human-resume", currentProgramHash: fiber.programHash, cap, kekId: space.compartmentId });
    if (!wake.ok) return markStale(wake.state, wake.reason ?? "WakeRejected");
    const basis = peekBackend.validateRunBasis();
    if (!basis.ok || peekBackend.mandateFingerprint() !== fiber.mandateFingerprint) {
      return markStale("NeedsReauthorization", !basis.ok ? basis.reason : "MandateFingerprintChanged");
    }
    const eff = deps.kernel.getEffect(fiber.effectId);
    if (!eff) return markStale("NeedsReauthorization", "EffectNotFound");
    if (eff.state === "Prepared") deps.kernel.authorizeEffect(fiber.effectId, HUMAN_PORT_ID);
    else if (eff.state !== "Authorized") return markStale("NeedsReauthorization", `EffectStateInvalid:${String(eff.state)}`);
    let disp: Awaited<ReturnType<typeof deps.mcpManager.dispatchStagedTool>>;
    try {
      disp = await deps.mcpManager.dispatchStagedTool({ connector, spaceId: space.id, compartmentId: space.compartmentId, effectId: fiber.effectId, redactor: activeRedactor });
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : "DispatchFailed";
      const replacedMsg = rawMsg.split(fiber.connectorId).join(safeConnectorId);
      const scrubbedErr =
        safeConnectorId !== fiber.connectorId && rawMsg.includes(fiber.connectorId)
          ? err instanceof McpPortError
            ? new McpPortError(err.code, replacedMsg, err.status)
            : new Error(replacedMsg)
          : err;
      markStale("NeedsReauthorization", redactOutboundWireText(scrubbedErr instanceof Error ? scrubbedErr.message : rawMsg, activeRedactor, deps.redactor));
      return { ok: false, resp: params.mapError(scrubbedErr) };
    }
    const liveEffectState = deps.kernel.getEffect(fiber.effectId)?.state ?? disp.state;
    const isUnknownOrDispatched =
      disp.state === "OutcomeUnknown" || disp.state === "Dispatched" ||
      liveEffectState === "OutcomeUnknown" || liveEffectState === "Dispatched";
    const effectiveState = isUnknownOrDispatched
      ? (liveEffectState === "OutcomeUnknown" || disp.state === "OutcomeUnknown" ? "OutcomeUnknown" : "Dispatched")
      : disp.state;
    fiber.status = "resumed";
    fiber.updatedAtMs = now();
    peekBackend.saveSuspendedFiber(fiber);
    peekBackend.emitDaemonEvent?.("s2.fiber_resumed", {
      spaceId: space.id, fiberId, kind: "mcp_effect", approved: true,
      effectId: fiber.effectId, effectState: effectiveState, connectorId: safeConnectorId, ...botMeta,
    });
    return {
      ok: true,
      outcome: {
        status: "dispatched",
        effectState: effectiveState,
        ...(isUnknownOrDispatched ? { replayForbidden: true } : {}),
        fiberId, kind: "mcp_effect", effectId: fiber.effectId,
        connectorId: safeConnectorId, toolName: fiber.toolName ?? null,
        witnessSha256: disp.witnessSha256,
        result: redactOutboundWireUnknown(disp.result, activeRedactor, deps.redactor),
      },
      ...(isUnknownOrDispatched
        ? { haltReason: `${effectiveState}: MCP effect outcome is ${effectiveState}; continuation halted without replay` }
        : {}),
    };
  });
}
