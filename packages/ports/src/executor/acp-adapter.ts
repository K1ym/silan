import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import {
  AGENT_METHODS,
  CLIENT_METHODS,
  PROTOCOL_VERSION,
  client as createAcpClient,
  ndJsonStream,
  type AgentApp,
  type McpServer,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type Stream,
} from "@agentclientprotocol/sdk";
import type { CapToken, Microkernel, Right } from "../../../kernel/src/index.ts";
import { zeroBuffer, type OutputRedactor, type PreSendSecretScanner } from "../../../secrets/src/index.ts";
import type { CompartmentEnvelopeStore } from "../effects/envelope-store.ts";
import { checkAcpPermissionAgainstCapCeiling } from "./acp-permission-guard.ts";
import { extractSilanToolEffectRefs, listAuthorizedBridgeToolNames } from "./ephemeral-mcp-bridge.ts";
import {
  buildNativeSessionHistoryWatermark,
  formatExternalActiveWorkTailBlock,
  formatExternalExecutorHistory,
  formatResumedInterveningHistory,
  normalizeNativeSessionSlotKey,
  resolveNativeSessionStorageTarget,
  sanitizeExternalExecutorStepRequest,
  type NativeSessionHistoryWatermark,
  type ResolvedNativeSessionTarget,
} from "./s2-adapter-helpers.ts";
import {
  buildWhitelistedEnv,
  createExecutorStreamRedactors,
  createIsolatedExecHome,
  emitRedactedExecutorEvent,
  killAndWaitChildBounded,
  killChildBounded,
  parseStructuredPayload,
  prepareIsolatedCwd,
  probeExecutableAvailable,
  redactOutboundWireText,
  resolveStepApiKeyBuffer,
  sha256Text,
  type ExecutorCapabilities,
  type ExecutorIsolationLaunchResult,
  type ExecutorPort,
  type ExecutorStepRequest,
  type ExecutorStepResult,
  type ExecutorToolTranscript,
} from "./types.ts";

export { checkAcpPermissionAgainstCapCeiling };

export const ACP_EXECUTOR_PORT_ID = "acp-executor-port";
const ACP_STDERR_RING_MAX = 16 * 1024;

interface InflightAcpCompletion {
  effectId: string;
  witnessSha256: string;
  settle: (outcome: { ok: boolean; witness?: Record<string, unknown> }) => void;
}

interface StoredAcpSession {
  ownership?: {
    ownerSpaceId?: string | null;
    ownerBotId?: string | null;
    runId?: string | null;
    slotKey?: string;
  };
  harness: string;
  sessionId: string;
  historyWatermark?: NativeSessionHistoryWatermark;
}

function sanitizeAcpSessionId(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const clean = raw.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (clean.length === 0 || clean.length > 256) return undefined;
  return clean;
}

export function buildAcpSessionArtifactId(
  harness: string,
  sessionId: string,
  normalizedSlotKey?: string,
): string {
  const prefix = harness === "antigravity" ? "antigravity" : "acp";
  const sessionDigest = sha256Text(sessionId);
  if (normalizedSlotKey !== undefined) {
    const cleanSlot = normalizeNativeSessionSlotKey(normalizedSlotKey);
    return `${prefix}_slot_${sha256Text(cleanSlot).slice(0, 16)}_${sessionDigest.slice(0, 16)}`;
  }
  return `${prefix}_${sessionDigest.slice(0, 24)}`;
}

export interface AcpSessionDiscoveryProbeResult {
  readonly protocolVersion: number;
  readonly agentInfo?: { readonly name?: string; readonly version?: string; readonly title?: string | null };
  readonly authMethods: string[];
  readonly authenticatedMethodId?: string;
  readonly mcpCapabilities?: Record<string, unknown>;
  readonly sessionCapabilities?: Record<string, unknown>;
  readonly sessionId?: string;
  readonly isolationMode?: string;
}

export interface AcpExecutorAdapterOptions {
  /** Executor harness slug (`"acp"` default, or `"antigravity"` for `agy acp`). */
  harness?: string;
  command?: string;
  args?: readonly string[];
  /** Optional read-only auth profile dir (e.g. `~/.silan-data/runtime-auth/antigravity`). */
  authProfileDir?: string;
  kernel: Microkernel;
  envelopeStore: CompartmentEnvelopeStore;
  redactor?: OutputRedactor;
  scanner?: PreSendSecretScanner;
  permissionTimeoutMs?: number;
  pollIntervalMs?: number;
  onEffectPrepared?: (ev: { effectId: string; spaceId: string; portId: string; sinkId: string; witnessSha256: string }) => void;
  onEffectDispatched?: (ev: { effectId: string; spaceId: string; portId: string; sinkId: string; state: string }) => void;
  targetFactory?: (req: ExecutorStepRequest, cwd: string) => Stream | AgentApp;
  nowMs?: () => number;
}

function mintAcpEffectCap(kernel: Microkernel, req: ExecutorStepRequest, sinkId: string, ttlMs: number): CapToken {
  const bootNow = kernel.clock.bootNowMs();
  return {
    id: `cap_acp_${crypto.randomUUID().slice(0, 12)}`,
    issuer: ACP_EXECUTOR_PORT_ID,
    subject: req.spaceId ?? req.compartmentId,
    compartment: req.compartmentId,
    allowedActions: [{ right: "Export", target: sinkId, purpose: "external_effect", worldScope: "real" }],
    issuedEpoch: kernel.getAuthorityEpoch(),
    execExpiresBootMs: bootNow + Math.max(10_000, ttlMs),
    kekExpiresBootMs: bootNow + Math.max(10_000, ttlMs),
    worldScope: "real",
    maxDisclosureBits: 0,
  };
}

/**
 * Production ExecutorPort over @agentclientprotocol/sdk (Apache-2.0).
 * Enforces capCeiling BEFORE staging Ring-0 2PC, uses PR-B1 opaque-digest Ring-0 staging + Space-KEK envelopes,
 * and cancels pending Ring-0 effects + kills subprocess immediately on AbortSignal / authority_epoch flip / timeout.
 */
export class AcpExecutorAdapter implements ExecutorPort {
  readonly recordsSpendDirectly = false;
  readonly capabilities: ExecutorCapabilities;

  private readonly opts: AcpExecutorAdapterOptions;
  private readonly nowMs: () => number;

  constructor(opts: AcpExecutorAdapterOptions) {
    this.opts = opts;
    this.nowMs = opts.nowMs ?? (() => Date.now());
    this.capabilities = {
      harness: opts.harness ?? "acp",
      supportsStreaming: true,
      supportsResume: Boolean(opts.envelopeStore),
      supportsToolCalls: true,
      supportsStructuredOutput: true,
      requiresExternalBinary: true,
    };
  }

  private loadVerifiedResumeSession(
    req: ExecutorStepRequest,
    sessionTarget: ResolvedNativeSessionTarget | null,
  ): { sessionId: string; historyWatermark?: NativeSessionHistoryWatermark } | undefined {
    if (!this.opts.envelopeStore || !sessionTarget || !req.resumeSessionId) return undefined;
    const artifactId = buildAcpSessionArtifactId(
      this.capabilities.harness,
      req.resumeSessionId,
      sessionTarget.normalizedSlotKey,
    );
    const saved = this.opts.envelopeStore.loadCompartmentArtifact<StoredAcpSession>(
      sessionTarget.compartmentId,
      "sessions",
      artifactId,
    );
    const expectedSpaceId = req.spaceId ?? null;
    const expectedOwnerBotId = req.botId ?? "brain";
    const own = saved?.ownership;
    const slotMatches =
      sessionTarget.normalizedSlotKey !== undefined
        ? own?.slotKey === sessionTarget.normalizedSlotKey
        : own?.slotKey === undefined;
    const ownershipValid =
      slotMatches &&
      (own && typeof own === "object"
        ? (own.ownerBotId ?? "brain") === expectedOwnerBotId && (own.ownerSpaceId ?? null) === expectedSpaceId
        : expectedSpaceId === null);
    const harnessMatches = !saved?.harness || saved.harness === this.capabilities.harness;
    const sid = sanitizeAcpSessionId(saved?.sessionId ?? req.resumeSessionId);
    if (saved && ownershipValid && harnessMatches && sid) {
      return {
        sessionId: sid,
        ...(saved.historyWatermark ? { historyWatermark: saved.historyWatermark } : {}),
      };
    }
    return undefined;
  }

  private saveSessionSnapshot(
    req: ExecutorStepRequest,
    sessionTarget: ResolvedNativeSessionTarget | null,
    sessionId: string,
    assistantReply: string,
  ): void {
    if (!this.opts.envelopeStore || !sessionTarget || !sessionId) return;
    const now = this.nowMs();
    const historyWatermark = buildNativeSessionHistoryWatermark({
      history: req.history,
      prompt: req.prompt,
      assistantReply,
      nowMs: now,
    });
    const artifactId = buildAcpSessionArtifactId(
      this.capabilities.harness,
      sessionId,
      sessionTarget.normalizedSlotKey,
    );
    this.opts.envelopeStore.saveCompartmentArtifact(
      sessionTarget.compartmentId,
      "sessions",
      artifactId,
      {
        ownership: {
          ownerSpaceId: req.spaceId ?? null,
          ownerBotId: req.botId ?? "brain",
          runId: req.runId ?? null,
          ...(sessionTarget.normalizedSlotKey !== undefined ? { slotKey: sessionTarget.normalizedSlotKey } : {}),
        },
        harness: this.capabilities.harness,
        sessionId,
        historyWatermark,
      },
      now,
    );
  }

  async isAvailable(): Promise<{ available: boolean; reason?: string }> {
    if (this.opts.targetFactory) return { available: true };
    if (!this.opts.command) return { available: false, reason: "ACP command not configured" };
    const probed = probeExecutableAvailable(this.opts.command);
    return probed.available ? { available: true } : { available: false, reason: probed.reason ?? "ACP command not found" };
  }

  private async openAcpTransport(
    req: Pick<
      ExecutorStepRequest,
      | "signal"
      | "isolationLauncher"
      | "mcpBridge"
      | "apiKey"
      | "authProfileDir"
      | "authProfileMountTarget"
      | "allowedEgressOrigins"
      | "allowLocalGatewayOrigins"
      | "customGateway"
    > & { allowedTools?: readonly string[] },
    cwd: string,
    useDefaultAuthProfile: boolean,
  ): Promise<{
    target: Stream | AgentApp;
    mcpServers: McpServer[];
    hasApiKey: boolean;
    isolationMode?: string;
    raceWithSpawn: <T>(p: Promise<T>) => Promise<T>;
    getSpawnErrorDetail: (scrubText: (s: string) => string) => string | null;
    killChildNow: () => void;
    cleanup: () => Promise<void>;
  }> {
    const isolatedHome = this.opts.targetFactory ? null : createIsolatedExecHome("silan-exec-home-");
    const keyBuf = resolveStepApiKeyBuffer(req as ExecutorStepRequest);
    const hasApiKey = Boolean(keyBuf && keyBuf.byteLength > 0);
    let launch: ExecutorIsolationLaunchResult | null = null;
    let child: ChildProcess | null = null;
    let stderrRing = Buffer.alloc(0);
    let spawnError: Error | null = null;
    let rejectSpawn: ((err: Error) => void) | null = null;
    const spawnErrorPromise = new Promise<never>((_resolve, reject) => {
      rejectSpawn = reject;
    });
    spawnErrorPromise.catch(() => {});

    try {
      let target: Stream | AgentApp;
      if (this.opts.targetFactory) {
        target = this.opts.targetFactory(req as ExecutorStepRequest, cwd);
      } else {
        if (!this.opts.command) throw new Error("AcpUnavailable: no ACP command configured");
        const stepEnvExtras: Record<string, string> = {
          ...(req.mcpBridge ? { SILAN_MCP_BRIDGE_TOKEN: req.mcpBridge.token } : {}),
          ...(keyBuf ? { GEMINI_API_KEY: keyBuf.toString("utf8") } : {}),
          ...(req.customGateway?.baseUrl ? { GOOGLE_GEMINI_BASE_URL: req.customGateway.baseUrl } : {}),
        };
        if (keyBuf) zeroBuffer(keyBuf);
        if (req.isolationLauncher) {
          const effectiveAuthProfileDir =
            req.authProfileDir === null
              ? undefined
              : req.authProfileDir !== undefined
                ? req.authProfileDir
                : useDefaultAuthProfile && (req.allowedTools?.length ?? 0) > 0
                  ? this.opts.authProfileDir
                  : undefined;
          launch = await req.isolationLauncher.prepareLaunch({
            harness: this.capabilities.harness,
            commandArgv: [this.opts.command, ...(this.opts.args ?? [])],
            scratchCwd: cwd,
            env: Object.keys(stepEnvExtras).length > 0 ? stepEnvExtras : undefined,
            mcpSocketPath: req.mcpBridge?.socketPath,
            allowedEgressOrigins: req.allowedEgressOrigins,
            allowLocalGatewayOrigins: req.allowLocalGatewayOrigins,
            ...(effectiveAuthProfileDir ? { authProfileDir: effectiveAuthProfileDir } : {}),
            ...(effectiveAuthProfileDir && req.authProfileMountTarget
              ? { authProfileMountTarget: req.authProfileMountTarget }
              : {}),
            signal: req.signal,
          });
          child = spawn(launch.command, launch.args, {
            shell: false,
            detached: process.platform !== "win32",
            cwd: launch.cwd,
            env: launch.env,
            stdio: ["pipe", "pipe", "pipe"],
          });
        } else {
          const env = buildWhitelistedEnv({ ...isolatedHome!.envVars, ...stepEnvExtras });
          child = spawn(this.opts.command, [...(this.opts.args ?? [])], {
            shell: false,
            detached: process.platform !== "win32",
            cwd,
            env,
            stdio: ["pipe", "pipe", "pipe"],
          });
        }
        // Bounded 16 KiB stderr ring-buffer drain immediately after spawn (`C1-H3`) prevents OS pipe deadlock.
        child.stderr?.on("data", (d: Buffer) => {
          const buf = Buffer.isBuffer(d) ? d : Buffer.from(d);
          if (buf.byteLength >= ACP_STDERR_RING_MAX) {
            stderrRing = Buffer.from(buf.subarray(buf.byteLength - ACP_STDERR_RING_MAX));
          } else {
            const merged = Buffer.concat([stderrRing, buf]);
            stderrRing = merged.byteLength > ACP_STDERR_RING_MAX
              ? Buffer.from(merged.subarray(merged.byteLength - ACP_STDERR_RING_MAX))
              : merged;
          }
        });
        child.on("error", (err) => {
          spawnError = err;
          rejectSpawn?.(new Error(`AcpSpawnFailed: ${err.message}`));
        });
        child.stdin?.on("error", () => {});
        const stdin = Writable.toWeb(child.stdin!) as WritableStream<Uint8Array>;
        const stdout = Readable.toWeb(child.stdout!) as ReadableStream<Uint8Array>;
        target = ndJsonStream(stdin, stdout);
      }

      const mcpServers: McpServer[] = req.mcpBridge
        ? [
            {
              name: "silan",
              command: launch ? launch.nodePathInSandbox : fs.realpathSync(process.execPath),
              args: [
                launch
                  ? path.join(launch.bridgeRootInSandbox, "apps/cli/src/mcp-bridge-stdio.ts")
                  : path.resolve("apps/cli/src/mcp-bridge-stdio.ts"),
                "--socket",
                launch?.mcpSocketInSandbox ?? req.mcpBridge.socketPath,
              ],
              env: [{ name: "SILAN_MCP_BRIDGE_TOKEN", value: req.mcpBridge.token }],
            },
          ]
        : [];

      return {
        target,
        mcpServers,
        hasApiKey,
        ...(launch?.isolationMode ? { isolationMode: launch.isolationMode } : {}),
        raceWithSpawn: <T>(p: Promise<T>) => (child ? Promise.race([p, spawnErrorPromise]) : p),
        getSpawnErrorDetail: (scrubText) => {
          if (!spawnError) return null;
          const stderrPreview = scrubText(stderrRing.toString("utf8").trim()).slice(0, 200);
          return `AcpSpawnFailed: ${spawnError.message}${stderrPreview ? ` (${stderrPreview})` : ""}`;
        },
        killChildNow: () => {
          if (child) killChildBounded(child);
        },
        cleanup: async () => {
          if (keyBuf) zeroBuffer(keyBuf);
          if (child) await killAndWaitChildBounded(child);
          await launch?.cleanup().catch(() => {});
          isolatedHome?.cleanup();
        },
      };
    } catch (err) {
      if (keyBuf) zeroBuffer(keyBuf);
      if (child) await killAndWaitChildBounded(child);
      await launch?.cleanup().catch(() => {});
      isolatedHome?.cleanup();
      throw err;
    }
  }

  /**
   * Runs an offline/isolated ACP handshake (`initialize` -> optional `authenticate` -> `session/new` with
   * Silan `mcpServers`) through the exact same confinement launcher & MCP stdio wiring as `executeStep`,
   * without dispatching a prompt turn.
   */
  async probeSessionDiscovery(
    req: Pick<
      ExecutorStepRequest,
      | "signal"
      | "scratchCwd"
      | "mountedFolders"
      | "isolationLauncher"
      | "mcpBridge"
      | "apiKey"
      | "authProfileDir"
      | "authProfileMountTarget"
      | "allowedEgressOrigins"
      | "allowLocalGatewayOrigins"
      | "customGateway"
      | "redactor"
      | "outboundRedactor"
    >,
  ): Promise<AcpSessionDiscoveryProbeResult> {
    if (req.signal.aborted) throw new Error("ExecutorAborted: signal already aborted before ACP discovery probe");
    const activeRedactor = req.redactor ?? this.opts.redactor;
    const scrubText = (s: string) => redactOutboundWireText(s, activeRedactor, req.outboundRedactor);
    const isolatedCwd = req.scratchCwd
      ? { cwd: req.scratchCwd, isTemp: false, cleanup: () => {} }
      : prepareIsolatedCwd(req.mountedFolders, { forceScratchCwd: true });
    let transport: Awaited<ReturnType<AcpExecutorAdapter["openAcpTransport"]>> | null = null;
    const onAbort = () => transport?.killChildNow();
    req.signal.addEventListener("abort", onAbort, { once: true });

    try {
      transport = await this.openAcpTransport(req, isolatedCwd.cwd, false);
      let probeResult: AcpSessionDiscoveryProbeResult | null = null;
      const app = createAcpClient({ name: "silan-acp-discovery-probe" })
        .onRequest(CLIENT_METHODS.session_request_permission, async () => ({ outcome: { outcome: "cancelled" } }))
        .onNotification(CLIENT_METHODS.session_update, () => {});
      await transport.raceWithSpawn(
        app.connectWith(transport.target, async (ctx) => {
          const initRes = await ctx.request(AGENT_METHODS.initialize, { protocolVersion: PROTOCOL_VERSION });
          const authMethods = Array.isArray(initRes?.authMethods)
            ? initRes.authMethods
                .map((m) => (m && typeof m === "object" && typeof (m as { id?: unknown }).id === "string" ? (m as { id: string }).id : ""))
                .filter(Boolean)
            : [];
          let authenticatedMethodId: string | undefined;
          if (transport!.hasApiKey && authMethods.includes("gemini-api-key")) {
            await ctx.request(AGENT_METHODS.authenticate, { methodId: "gemini-api-key" });
            authenticatedMethodId = "gemini-api-key";
          }
          const sessionRes = await ctx.request(AGENT_METHODS.session_new, {
            cwd: isolatedCwd.cwd,
            mcpServers: transport!.mcpServers,
          });
          probeResult = {
            protocolVersion: initRes.protocolVersion,
            ...(initRes.agentInfo ? { agentInfo: initRes.agentInfo } : {}),
            authMethods,
            ...(authenticatedMethodId ? { authenticatedMethodId } : {}),
            ...(initRes.agentCapabilities?.mcpCapabilities
              ? { mcpCapabilities: initRes.agentCapabilities.mcpCapabilities as Record<string, unknown> }
              : {}),
            ...(initRes.agentCapabilities?.sessionCapabilities
              ? { sessionCapabilities: initRes.agentCapabilities.sessionCapabilities as Record<string, unknown> }
              : {}),
            ...(sanitizeAcpSessionId(sessionRes?.sessionId) ? { sessionId: sanitizeAcpSessionId(sessionRes?.sessionId) } : {}),
            ...(transport!.isolationMode ? { isolationMode: transport!.isolationMode } : {}),
          };
        }),
      );
      const spawnErr = transport.getSpawnErrorDetail(scrubText);
      if (spawnErr) throw new Error(spawnErr);
      if (!probeResult) throw new Error("AcpProbeIncomplete: ACP handshake did not return session metadata");
      return probeResult;
    } finally {
      req.signal.removeEventListener("abort", onAbort);
      await transport?.cleanup();
      isolatedCwd.cleanup();
    }
  }

  async executeStep(req: ExecutorStepRequest): Promise<ExecutorStepResult> {
    const activeRedactor = req.redactor ?? this.opts.redactor;
    const outRed = req.outboundRedactor;
    const scrubText = (s: string) => redactOutboundWireText(s, activeRedactor, outRed);
    const activeScanner = req.scanner ?? this.opts.scanner;
    req = sanitizeExternalExecutorStepRequest(req, activeScanner, activeRedactor);
    if (req.signal.aborted) throw new Error("ExecutorAborted: signal already aborted before ACP dispatch");
    const sessionTarget = resolveNativeSessionStorageTarget(req);
    const resumeSession = this.loadVerifiedResumeSession(req, sessionTarget);

    const startMs = this.nowMs();
    const startEpoch = this.opts.kernel.getAuthorityEpoch();
    const useWorktree = Boolean(req.worktreeDir && req.capCeiling.allowFileWrite);
    const isolatedCwd = useWorktree
      ? { cwd: req.worktreeDir!, isTemp: false, cleanup: () => {} }
      : req.scratchCwd
        ? { cwd: req.scratchCwd, isTemp: false, cleanup: () => {} }
        : prepareIsolatedCwd(req.mountedFolders, { forceScratchCwd: true });
    let transport: Awaited<ReturnType<AcpExecutorAdapter["openAcpTransport"]>> | null = null;
    const pendingEffects = new Set<string>();
    const inflightCompletions = new Map<string, InflightAcpCompletion>();
    const inflightDispatches: Array<Promise<void>> = [];
    const toolTranscripts: ExecutorToolTranscript[] = [];
    const observedBatchIds: string[] = [];
    let observedSuspendedFiberId: string | null = null;
    const chunks: string[] = [];
    const streamRedactors = createExecutorStreamRedactors(req.onEvent, activeRedactor, outRed);
    const authorizedSilanMcpTools = req.mcpBridge
      ? new Set(
          listAuthorizedBridgeToolNames({
            spaceId: req.spaceId,
            allowFileWrite: req.capCeiling.allowFileWrite && req.spaceId !== null,
            allowedRights: req.capCeiling.allowedRights as Right[],
            allowedToolNames:
              req.authorizedTools !== undefined
                ? req.authorizedTools
                : req.allowedTools.length > 0
                  ? req.allowedTools
                  : undefined,
            backend: req.s2Backend,
          }),
        )
      : undefined;
    let inputTokens = 0;
    let outputTokens = 0;
    let costUsd = 0;
    let hasReportedUsage = false;
    let activeSessionId: string | undefined;
    let suppressingReplayUpdates = false;

    const settleUnconfirmedAsUnknown = () => {
      for (const entry of inflightCompletions.values()) {
        entry.settle({ ok: false });
      }
      inflightCompletions.clear();
    };

    const cancelAllPending = () => {
      for (const effId of pendingEffects) {
        try {
          this.opts.kernel.cancelEffect(effId);
        } catch {
          // already resolved/cancelled
        }
      }
      pendingEffects.clear();
      settleUnconfirmedAsUnknown();
      transport?.killChildNow();
    };

    const onAbort = () => cancelAllPending();
    req.signal.addEventListener("abort", onAbort, { once: true });

    try {
      emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "status", state: "thinking" }, outRed);
      transport = await this.openAcpTransport(req, isolatedCwd.cwd, true);

      const app = createAcpClient({ name: "silan-acp-client" })
        .onRequest(CLIENT_METHODS.session_request_permission, async ({ params }): Promise<RequestPermissionResponse> => {
          return this.handlePermissionRequest(
            params,
            req,
            isolatedCwd.cwd,
            startEpoch,
            pendingEffects,
            inflightCompletions,
            inflightDispatches,
            activeRedactor,
            authorizedSilanMcpTools,
          );
        })
        .onNotification(CLIENT_METHODS.session_update, ({ params }) => {
          if (suppressingReplayUpdates) return;
          const u = params.update;
          if (u.sessionUpdate === "agent_message_chunk" && u.content.type === "text") {
            const safe = streamRedactors.pushDelta(u.content.text);
            if (safe) chunks.push(safe);
          } else if (u.sessionUpdate === "agent_thought_chunk" && u.content.type === "text") {
            streamRedactors.pushThinking(u.content.text);
          } else if (u.sessionUpdate === "tool_call") {
            emitRedactedExecutorEvent(req.onEvent, activeRedactor, {
              type: "tool_start",
              toolName: u.name ?? u.title ?? u.kind ?? "tool",
              callId: u.toolCallId,
            }, outRed);
          } else if (u.sessionUpdate === "tool_call_update" && (u.status === "completed" || u.status === "failed")) {
            const excerpt = scrubText(JSON.stringify(u.rawOutput ?? u.title ?? "")).slice(0, 400);
            const outputSha256 = sha256Text(excerpt);
            const status = u.status === "failed" ? "error" : "ok";
            const toolName = u.name ?? u.title ?? u.kind ?? "tool";
            emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "tool_end", toolName, callId: u.toolCallId, status, outputSha256 }, outRed);
            toolTranscripts.push({ toolName, status, outputSha256, excerpt });
            if (u.status === "completed" && authorizedSilanMcpTools && authorizedSilanMcpTools.size > 0) {
              const refs = extractSilanToolEffectRefs(toolName, u.rawOutput);
              if (refs.batchId && !observedBatchIds.includes(refs.batchId)) observedBatchIds.push(refs.batchId);
              if (refs.suspendedFiberId) observedSuspendedFiberId = refs.suspendedFiberId;
            }
            const inflight = inflightCompletions.get(u.toolCallId);
            if (inflight) {
              inflightCompletions.delete(u.toolCallId);
              if (u.status === "completed") {
                inflight.settle({ ok: true, witness: { witnessSha256: inflight.witnessSha256, outputSha256 } });
              } else {
                inflight.settle({ ok: false });
              }
            }
          } else if (u.sessionUpdate === "usage_update") {
            const rawUsage = u as unknown as { used?: number; cost?: { amount?: number } };
            if (typeof rawUsage.cost?.amount === "number" && Number.isFinite(rawUsage.cost.amount)) {
              costUsd = Math.max(costUsd, rawUsage.cost.amount);
              hasReportedUsage = true;
            }
            if (typeof rawUsage.used === "number" && Number.isFinite(rawUsage.used)) {
              inputTokens = Math.max(inputTokens, rawUsage.used);
              hasReportedUsage = true;
            }
            if (hasReportedUsage) {
              req.onUsageObserved?.({ inputTokens, outputTokens, costUsd: Number(costUsd.toFixed(6)), usageOrigin: "reported" });
            }
          }
        });

      const activeWorkTailBlock = formatExternalActiveWorkTailBlock(req.activeWorkContextBlock, {
        scanner: activeScanner,
        redactor: activeRedactor,
        outboundRedactor: req.outboundRedactor,
      });
      const buildPrompt = (historyBlock: string): string =>
        [
          req.staticSystemPrefix,
          req.dynamicContext ? `\n[Context Manifest]\n${req.dynamicContext}` : "",
          ...(historyBlock ? [`\n${historyBlock}`] : []),
          `\n[Task]\n${req.prompt}`,
          ...(activeWorkTailBlock ? [`\n${activeWorkTailBlock}`] : []),
        ].join("\n");
      const freshPrompt = buildPrompt(formatExternalExecutorHistory(req.history, { currentPrompt: req.prompt }));
      const resumedPrompt = resumeSession
        ? buildPrompt(formatResumedInterveningHistory(req.history, resumeSession.historyWatermark, req.prompt))
        : freshPrompt;

      const { mcpServers, hasApiKey } = transport;
      await transport.raceWithSpawn(
        app.connectWith(transport.target, async (ctx) => {
          const initRes = await ctx.request(AGENT_METHODS.initialize, { protocolVersion: PROTOCOL_VERSION });
          if (
            hasApiKey &&
            Array.isArray(initRes?.authMethods) &&
            initRes.authMethods.some((m) => m && typeof m === "object" && (m as { id?: unknown }).id === "gemini-api-key")
          ) {
            await ctx.request(AGENT_METHODS.authenticate, { methodId: "gemini-api-key" });
          }
          let resumedOk = false;
          if (resumeSession) {
            const caps = initRes?.agentCapabilities;
            if (caps?.sessionCapabilities?.resume) {
              try {
                await ctx.request(AGENT_METHODS.session_resume, {
                  sessionId: resumeSession.sessionId,
                  cwd: isolatedCwd.cwd,
                  mcpServers,
                });
                resumedOk = true;
              } catch {
                resumedOk = false;
              }
            }
            if (!resumedOk && caps?.loadSession) {
              suppressingReplayUpdates = true;
              try {
                await ctx.request(AGENT_METHODS.session_load, {
                  sessionId: resumeSession.sessionId,
                  cwd: isolatedCwd.cwd,
                  mcpServers,
                });
                resumedOk = true;
              } catch {
                resumedOk = false;
              } finally {
                suppressingReplayUpdates = false;
              }
            }
          }
          if (resumedOk && resumeSession) {
            activeSessionId = resumeSession.sessionId;
            await ctx.request(
              AGENT_METHODS.session_prompt,
              { sessionId: resumeSession.sessionId, prompt: [{ type: "text", text: resumedPrompt }] },
              { cancellationSignal: req.signal, stopWaitingOnCancel: true },
            );
          } else {
            await ctx.buildSession({ cwd: isolatedCwd.cwd, mcpServers }).withSession(async (session) => {
              activeSessionId = sanitizeAcpSessionId(session.sessionId);
              await session.prompt(freshPrompt, { cancellationSignal: req.signal, stopWaitingOnCancel: true });
            });
          }
        }),
      );
      const spawnErr = transport.getSpawnErrorDetail(scrubText);
      if (spawnErr) throw new Error(spawnErr);

      // Any Dispatched ACP effect still awaiting `tool_call_update(completed)` at session close becomes OutcomeUnknown.
      settleUnconfirmedAsUnknown();
      if (inflightDispatches.length > 0) await Promise.allSettled(inflightDispatches);

      const tail = streamRedactors.flushAll();
      if (tail.deltaTail) chunks.push(tail.deltaTail);
      if (req.signal.aborted) throw new Error("ExecutorAborted: ACP session aborted");
      const finalText = scrubText(chunks.join("").trim());
      if (sessionTarget && activeSessionId) {
        this.saveSessionSnapshot(req, sessionTarget, activeSessionId, finalText);
      }
      const structuredPayload = parseStructuredPayload(finalText);
      const actualCost = Number(Math.max(0, costUsd).toFixed(6));
      req.onUsageObserved?.({ inputTokens, outputTokens, costUsd: actualCost, usageOrigin: hasReportedUsage ? "reported" : "unavailable" });
      emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "status", state: "done" }, outRed);

      return {
        text: finalText,
        ...(structuredPayload ? { structuredPayload } : {}),
        ...(activeSessionId ? { sessionId: activeSessionId } : {}),
        ...(observedBatchIds.length > 0 ? { batchIds: observedBatchIds } : {}),
        ...(observedSuspendedFiberId ? { suspendedFiberId: observedSuspendedFiberId } : {}),
        toolTranscripts,
        usage: { inputTokens, outputTokens, costUsd: actualCost, durationMs: Math.max(0, this.nowMs() - startMs) },
        usageOrigin: hasReportedUsage ? "reported" : "unavailable",
        harness: this.capabilities.harness,
        provider: req.provider,
        modelId: req.modelId,
      };
    } finally {
      req.signal.removeEventListener("abort", onAbort);
      cancelAllPending();
      if (inflightDispatches.length > 0) await Promise.allSettled(inflightDispatches);
      streamRedactors.flushAll();
      await transport?.cleanup();
      isolatedCwd.cleanup();
    }
  }

  private async handlePermissionRequest(
    params: RequestPermissionRequest,
    req: ExecutorStepRequest,
    sessionCwd: string,
    startEpoch: number,
    pendingEffects: Set<string>,
    inflightCompletions: Map<string, InflightAcpCompletion>,
    inflightDispatches: Array<Promise<void>>,
    activeRedactor: OutputRedactor | undefined,
    authorizedSilanMcpTools?: ReadonlySet<string>,
  ): Promise<RequestPermissionResponse> {
    if (req.signal.aborted || this.opts.kernel.getAuthorityEpoch() !== startEpoch) {
      return { outcome: { outcome: "cancelled" } };
    }
    if (req.validateRunBasis && !req.validateRunBasis().ok) {
      return { outcome: { outcome: "cancelled" } };
    }
    // Hard lock (D3③ Guardrail #2): when allowedTools is empty and isolatedExecution is not enabled,
    // ACP may ONLY perform pure `think` actions — zero host read/search/write/execute/fetch tools allowed.
    if (req.allowedTools.length === 0 && req.isolatedExecution !== true) {
      const kind = params.toolCall.kind ?? "other";
      if (kind !== "think") {
        return { outcome: { outcome: "cancelled" } };
      }
    }
    const check = checkAcpPermissionAgainstCapCeiling(params.toolCall, req.capCeiling, req.mountedFolders ?? [], sessionCwd, {
      leakFirewall: req.leakFirewall,
      isolatedExecution: req.isolatedExecution,
      silanMcpToolNames: authorizedSilanMcpTools,
      spaceId: req.spaceId,
    });
    if (!check.allowed) {
      return { outcome: { outcome: "cancelled" } };
    }
    const allowOpt = params.options.find((o) => o.kind === "allow_once");
    if (!allowOpt) {
      return { outcome: { outcome: "cancelled" } };
    }
    if (!check.requiresStaging) {
      return { outcome: { outcome: "selected", optionId: allowOpt.optionId } };
    }

    const effectId = `eff_acp_${crypto.randomUUID().slice(0, 12)}`;
    const sinkId = "acp_permission";
    const witnessSha256 = sha256Text(
      JSON.stringify({
        toolCallId: params.toolCall.toolCallId,
        kind: params.toolCall.kind ?? "other",
        name: params.toolCall.name ?? "",
        locations: params.toolCall.locations ?? [],
        rawInput: params.toolCall.rawInput ?? null,
      }),
    );
    const timeoutMs = this.opts.permissionTimeoutMs ?? 30_000;
    const pollMs = this.opts.pollIntervalMs ?? 25;
    if (!req.spaceId) {
      emitRedactedExecutorEvent(req.onEvent, activeRedactor, {
        type: "status",
        state: "error",
        detail: "SpaceRequiredForEffectClass: staged ACP external effect is forbidden in Bot Home (spaceId=null)",
      }, req.outboundRedactor);
      return { outcome: { outcome: "cancelled" } };
    }
    const spaceId = req.spaceId;

    req.onDispatchedEffect?.(effectId);
    this.opts.kernel.prepareExternalEffect({
      effectId,
      portId: ACP_EXECUTOR_PORT_ID,
      declaredClass: "irreversible",
      mutexTuple: sha256Text(`${spaceId}:${sinkId}:${params.toolCall.toolCallId}`),
      sinkId,
      idempotent: false,
      probeMode: "monotonic_cursor",
      preWatermark: `sha256:${witnessSha256}`,
      payload: { witnessSha256, kind: params.toolCall.kind ?? "other" },
      cap: mintAcpEffectCap(this.opts.kernel, req, sinkId, timeoutMs + 5_000),
      cost: { money: 0 },
      taintLabels: ["space_context"],
      authorizedByHuman: false,
    });
    pendingEffects.add(effectId);

    const summary = redactOutboundWireText(
      `ACP permission requested: ${params.toolCall.title ?? params.toolCall.name ?? params.toolCall.kind ?? "action"}`,
      activeRedactor,
      req.outboundRedactor,
    ).slice(0, 400);

    this.opts.envelopeStore.saveEffectEnvelope({
      version: 1,
      effectId,
      spaceId,
      compartmentId: req.compartmentId,
      portId: ACP_EXECUTOR_PORT_ID,
      sinkId,
      effectClass: "irreversible",
      summary,
      witnessSha256,
      payload: {
        toolCallId: params.toolCall.toolCallId,
        kind: params.toolCall.kind ?? "other",
        name: params.toolCall.name ?? null,
        title: redactOutboundWireText(params.toolCall.title ?? "", activeRedactor, req.outboundRedactor),
      },
      createdAtMs: this.nowMs(),
    });
    this.opts.onEffectPrepared?.({ effectId, spaceId, portId: ACP_EXECUTOR_PORT_ID, sinkId, witnessSha256 });
    emitRedactedExecutorEvent(req.onEvent, activeRedactor, { type: "permission_staged", effectId, summary }, req.outboundRedactor);

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (req.signal.aborted || this.opts.kernel.getAuthorityEpoch() !== startEpoch) {
        try { this.opts.kernel.cancelEffect(effectId); } catch { /* ignore */ }
        pendingEffects.delete(effectId);
        return { outcome: { outcome: "cancelled" } };
      }
      const eff = this.opts.kernel.getEffect(effectId);
      if (!eff || eff.state === "Reconciled" || eff.state === "Confirmed") {
        pendingEffects.delete(effectId);
        return { outcome: { outcome: "cancelled" } };
      }
      if (eff.state === "Authorized") {
        pendingEffects.delete(effectId);
        let markDispatchStarted!: () => void;
        const dispatchStartedPromise = new Promise<void>((res) => { markDispatchStarted = res; });
        let completionSettled = false;
        let resolveCompletion!: (outcome: { ok: boolean; witness?: Record<string, unknown> }) => void;
        const completionPromise = new Promise<{ ok: boolean; witness?: Record<string, unknown> }>((res) => {
          resolveCompletion = (v) => {
            if (completionSettled) return;
            completionSettled = true;
            res(v);
          };
        });
        let preDispatchBlocked = false;
        const dispatchPromise = this.opts.kernel
          .dispatchExternalEffect(effectId, async () => {
            markDispatchStarted();
            return await completionPromise;
          })
          .then((disp) => {
            if (disp.state === "Reconciled") preDispatchBlocked = true;
            this.opts.onEffectDispatched?.({
              effectId,
              spaceId,
              portId: ACP_EXECUTOR_PORT_ID,
              sinkId,
              state: disp.state,
            });
          })
          .catch(() => {
            preDispatchBlocked = true;
          });
        inflightDispatches.push(dispatchPromise);

        let timer: ReturnType<typeof setTimeout> | null = null;
        let onSigAbort: (() => void) | null = null;
        const abortOrTimeout = new Promise<"cancelled">((res) => {
          if (req.signal.aborted) { res("cancelled"); return; }
          onSigAbort = () => res("cancelled");
          req.signal.addEventListener("abort", onSigAbort, { once: true });
          timer = setTimeout(() => res("cancelled"), Math.max(1, deadline - Date.now()));
          timer.unref?.();
        });
        const race = await Promise.race([
          dispatchStartedPromise.then(() => "started" as const),
          dispatchPromise.then(() => "blocked_or_settled" as const),
          abortOrTimeout,
        ]);
        if (timer) clearTimeout(timer);
        if (onSigAbort) req.signal.removeEventListener("abort", onSigAbort);

        if (race === "started" && !preDispatchBlocked && !req.signal.aborted) {
          inflightCompletions.set(params.toolCall.toolCallId, {
            effectId,
            witnessSha256,
            settle: resolveCompletion,
          });
          return { outcome: { outcome: "selected", optionId: allowOpt.optionId } };
        }
        resolveCompletion({ ok: false });
        await dispatchPromise;
        return { outcome: { outcome: "cancelled" } };
      }
      await new Promise((r) => setTimeout(r, pollMs));
    }

    try { this.opts.kernel.cancelEffect(effectId); } catch { /* ignore */ }
    pendingEffects.delete(effectId);
    return { outcome: { outcome: "cancelled" } };
  }
}
