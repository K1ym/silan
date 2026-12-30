import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { S2ToolBackend } from "../../../../packages/cognition/src/index.ts";
import type { Bot, BotCapPreset, S2PromptBundle, Space } from "../../../../packages/contracts/src/index.ts";
import type { CapToken, Right } from "../../../../packages/kernel/src/index.ts";
import {
  AcpExecutorAdapter,
  CodexExecutorAdapter,
  createIsolatedTempDir,
  listAuthorizedBridgeToolNames,
  probeExecutableAvailable,
  startEphemeralMcpBridge,
  type AcpSessionDiscoveryProbeResult,
  type EphemeralMcpBridgeHandle,
  type ExecutorIsolationLauncher,
  type ExecutorToolTranscript,
} from "../../../../packages/ports/src/index.ts";
import { probeBwrapAvailableAsync } from "../../../../packages/sandbox/src/index.ts";
import type { OutboundLeakFirewall, OutputRedactor, RuntimeCredentialLease } from "../../../../packages/secrets/src/index.ts";
import { createDaemon } from "../index.ts";
import { createS2ToolBackend, mintSpaceS2Cap } from "../s2/tool-backend.ts";
import type { DaemonAuthContext, DaemonHandle, RouteSafeDaemonDeps } from "../types.ts";
import { DaemonExecutorIsolationLauncher } from "./executor-isolation-launcher.ts";

export type ExternalCliHarness = "codex" | "antigravity";

export interface ExternalCliBinaryProbe {
  readonly command: string;
  readonly available: boolean;
  readonly resolvedPath?: string;
  readonly reason?: string;
}

export interface ExternalCliEnvironmentProbe {
  readonly bwrapAvailable: boolean;
  readonly codex: ExternalCliBinaryProbe;
  readonly antigravity: ExternalCliBinaryProbe;
}

/**
 * Probes locally installed external CLI binaries (`codex`, `agy`) and `bwrap` without
 * reading host credentials (`~/.codex`, `~/.config/antigravity`, `~/.silan-data`) or user files.
 */
export async function probeExternalCliEnvironment(opts?: {
  codexCommand?: string;
  antigravityCommand?: string;
  bwrapBinary?: string;
}): Promise<ExternalCliEnvironmentProbe> {
  const codexCmd = opts?.codexCommand ?? "codex";
  const agyCmd = opts?.antigravityCommand ?? "agy";
  const [bwrapAvailable, codexProbe, agyProbe] = await Promise.all([
    probeBwrapAvailableAsync(opts?.bwrapBinary ?? "bwrap"),
    Promise.resolve(probeExecutableAvailable(codexCmd)),
    Promise.resolve(probeExecutableAvailable(agyCmd)),
  ]);
  return {
    bwrapAvailable,
    codex: { command: codexCmd, ...codexProbe },
    antigravity: { command: agyCmd, ...agyProbe },
  };
}

/** Builds a `RouteSafeDaemonDeps` adapter view from a live `DaemonHandle` for S2/external bridge wiring. */
export function buildDaemonS2DepsFromHandle(
  daemon: DaemonHandle,
  dataDir: string,
  isolationLauncher?: ExecutorIsolationLauncher,
): RouteSafeDaemonDeps {
  const launcher = isolationLauncher ?? new DaemonExecutorIsolationLauncher({ silanDataDir: dataDir });
  return {
    dataDir,
    daemonHost: daemon.host,
    getDaemonPort: () => daemon.port,
    prestateBudgetBytes: 4 * 1024 * 1024,
    startupReport: daemon.startupReport,
    kernel: daemon.kernel,
    kekManager: daemon.kekManager,
    vault: daemon.vault,
    getRedactorForAuth: () => daemon.redactor,
    getRedactorForSpace: () => daemon.redactor,
    getLeakFirewallForAuth: () => daemon.leakFirewall,
    getLeakFirewallForSpace: () => daemon.leakFirewall,
    getScannerForSpace: () => daemon.scanner,
    redactor: daemon.redactor,
    scanner: daemon.scanner,
    leakFirewall: daemon.leakFirewall,
    store: daemon.store,
    memoryStore: daemon.memoryStore,
    noteStore: daemon.noteStore,
    commitmentStore: daemon.commitmentStore,
    marginNoteStore: daemon.marginNoteStore,
    deliberationSearchStore: daemon.deliberationSearchStore,
    planStore: daemon.planStore,
    playbookStore: daemon.playbookStore,
    trustCellStore: daemon.trustCellStore,
    workspaceGrantStore: daemon.workspaceGrantStore,
    pendingTrustEffectMeta: new Map(),
    preferenceRecorder: daemon.preferenceRecorder,
    synthesisStore: daemon.synthesisStore,
    tensionStore: daemon.tensionStore,
    cognitiveRuntime: daemon.cognitiveRuntime,
    imePairing: daemon.imePairing,
    imeInbox: daemon.imeInbox,
    clipperPort: daemon.clipperPort,
    audioPort: daemon.audioPort,
    folderSnapshotProvider: null as never,
    modelPort: daemon.modelPort,
    envelopeStore: daemon.envelopeStore,
    executorRegistry: daemon.executorRegistry,
    executorIsolationLauncher: launcher,
    disableExternalHarnesses: false,
    browserPort: daemon.browserPort,
    mcpManager: daemon.mcpManager,
    connectorOAuth: null as never,
    activeConnectorAborts: new Map(),
    nodeHub: daemon.nodeHub,
    sharedSpaces: daemon.sharedSpaces,
    sharedSpaceHub: daemon.sharedSpaceHub,
    teardownSpaceExternalPorts: () => {},
    hasInjectedModels: false,
    getRuntimeModelSettings: () => ({
      defaultProvider: null,
      defaultModelId: null,
      defaultThinkingEffort: "medium",
      customGateways: [],
    }),
    activeIsolatedRunAborts: new Map(),
    activeCollaborationLocks: new Set(),
    activeCollaborationAborts: new Map(),
    activeS2RunAborts: new Map(),
    s2AssetRegistry: daemon.s2AssetRegistry,
    outboxDeliveryStore: daemon.outboxDeliveryStore,
    brainExecutorSessions: daemon.brainExecutorSessions,
    activeWorkStore: daemon.activeWorkStore,
    nowMs: () => Date.now(),
  } as unknown as RouteSafeDaemonDeps;
}

export interface ManagedExternalMcpBridgeParams {
  readonly deps: RouteSafeDaemonDeps;
  readonly auth: DaemonAuthContext;
  readonly space: Space | null;
  readonly bot?: Bot | null;
  readonly actorId?: string;
  readonly actorScope?: string;
  readonly runId: string;
  readonly allowedRights: readonly Right[];
  readonly allowFileWrite: boolean;
  readonly allowedToolNames?: readonly string[];
  readonly promptBundle?: S2PromptBundle;
  readonly redactor?: OutputRedactor;
  readonly leakFirewall?: OutboundLeakFirewall;
  readonly validateRunBasis?: () => { ok: true } | { ok: false; reason: string };
  readonly onDispatchedEffect?: (effectId: string) => void;
  readonly signal: AbortSignal;
}

export interface ManagedExternalMcpBridgeHandle {
  readonly bridge: EphemeralMcpBridgeHandle;
  readonly authorizedTools: readonly string[];
  readonly cap: CapToken;
  readonly backend: S2ToolBackend;
  close(): Promise<void>;
}

/**
 * Prepares a step-scoped, `0600` Unix-socket external MCP bridge backed by the exact same
 * `createS2ToolBackend` + `mintSpaceS2Cap` + hot-reloadable S2 neutral tool descriptions + live
 * Ring-0 `authority_epoch` / run-basis revocation checks as native S2.
 */
export async function prepareManagedExternalMcpBridge(
  params: ManagedExternalMcpBridgeParams,
): Promise<ManagedExternalMcpBridgeHandle> {
  const spaceId = params.space?.id ?? null;
  const effectiveAllowFileWrite = params.allowFileWrite && spaceId !== null;
  const compartmentId = params.space?.compartmentId ?? params.bot?.compartmentId ?? "system:home";
  const actorId = params.actorId ?? (params.bot ? `bot:${params.bot.id}` : "silan:brain");
  const actorScope = params.actorScope ?? actorId;
  const redactor =
    params.redactor ??
    (spaceId ? params.deps.getRedactorForSpace(spaceId) : params.deps.getRedactorForAuth({ ...params.auth, spaceId: null }));
  const leakFirewall =
    params.leakFirewall ??
    (spaceId ? params.deps.getLeakFirewallForSpace(spaceId) : params.deps.getLeakFirewallForAuth(params.auth));
  const promptBundle = params.promptBundle ?? params.deps.s2AssetRegistry?.getSnapshot().prompts;

  const backend = createS2ToolBackend({
    deps: params.deps,
    auth: params.auth,
    space: params.space,
    bot: params.bot ?? null,
    actorId,
    actorScope,
    runId: params.runId,
    redactor,
    leakFirewall,
    validateRunBasis: params.validateRunBasis,
    onBeforeMutatingEffect: params.onDispatchedEffect,
  });

  const cap = mintSpaceS2Cap({
    deps: params.deps,
    spaceId,
    compartmentId,
    subject: actorScope,
    allowedRights: params.allowedRights,
    allowFileWrite: effectiveAllowFileWrite,
  });

  const authorizedTools = listAuthorizedBridgeToolNames({
    spaceId,
    allowFileWrite: effectiveAllowFileWrite,
    allowedRights: params.allowedRights,
    allowedToolNames: params.allowedToolNames,
    backend,
  });

  const sockDir = createIsolatedTempDir("silan-ext-mcp-");
  try {
    const bridge = await startEphemeralMcpBridge({
      socketDir: sockDir.dir,
      spaceId,
      backend,
      cap,
      allowedRights: params.allowedRights,
      allowFileWrite: effectiveAllowFileWrite,
      allowedToolNames: params.allowedToolNames,
      promptBundle,
      kernel: params.deps.kernel,
      validateRunBasis: params.validateRunBasis,
      redactor,
      outboundRedactor: params.deps.redactor,
      signal: params.signal,
      onDispatchedEffect: params.onDispatchedEffect,
    });
    return {
      bridge,
      authorizedTools,
      cap,
      backend,
      close: async () => {
        try {
          await bridge.close();
        } finally {
          sockDir.cleanup();
        }
      },
    };
  } catch (err) {
    sockDir.cleanup();
    throw err;
  }
}

export interface MinimalExternalCliAcceptanceOptions {
  readonly harness: ExternalCliHarness;
  /**
   * - `"offline_protocol"` (default): zero external network, zero paid calls, loopback/local protocol & MCP discovery probe.
   * - `"live_readonly"`: explicit operator opt-in ONLY (`allowNetwork: true`, explicit `modelId`, explicit credential),
   *   hard-locked read-only on a synthetic isolated temp fixture (never touches repo, user data, or write permissions).
   */
  readonly mode?: "offline_protocol" | "live_readonly";
  readonly allowNetwork?: boolean;
  readonly modelId?: string;
  readonly apiKey?: string;
  readonly credentialLease?: RuntimeCredentialLease;
  readonly authProfileDir?: string;
  readonly codexCommand?: string;
  readonly antigravityCommand?: string;
  readonly antigravityArgs?: readonly string[];
  readonly bwrapBinary?: string;
  readonly timeoutMs?: number;
}

export interface MinimalExternalCliAcceptanceReport {
  readonly ok: boolean;
  readonly harness: ExternalCliHarness;
  readonly mode: "offline_protocol" | "live_readonly";
  readonly readOnlyEnforced: true;
  readonly syntheticWorkspaceOnly: true;
  readonly binary: ExternalCliBinaryProbe;
  readonly bwrapAvailable: boolean;
  readonly completedSteps: readonly string[];
  readonly expectedAuthorizedTools: readonly string[];
  readonly discoveredSilanTools: readonly string[];
  readonly toolTranscripts: readonly ExecutorToolTranscript[];
  readonly responseText?: string;
  readonly acpProbe?: AcpSessionDiscoveryProbeResult;
  readonly blockedEgressEvents: ReadonlyArray<{ target: string; reason: string }>;
  readonly missingPrerequisites: readonly string[];
  readonly error?: string;
}

const LIVE_PROVIDER_EGRESS_ORIGINS: Readonly<Record<ExternalCliHarness, ReadonlyArray<{ hostname: string; port: number }>>> = {
  codex: [{ hostname: "api.openai.com", port: 443 }],
  antigravity: [
    { hostname: "generativelanguage.googleapis.com", port: 443 },
    { hostname: "cloudcode-pa.googleapis.com", port: 443 },
    { hostname: "oauth2.googleapis.com", port: 443 },
  ],
};

function startLoopbackCodexMockServer(fixtureFileName: string): Promise<{
  origin: string;
  port: number;
  getDiscoveredSilanTools: () => string[];
  getToolOutputObserved: () => string | null;
  close: () => Promise<void>;
}> {
  let discoveredTools: string[] = [];
  let observedToolOutput: string | null = null;
  let postTurn = 0;

  const server = http.createServer((req, res) => {
    if (req.method === "GET") {
      res.writeHead(426, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Use HTTPS POST for loopback protocol probe" } }));
      return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    req.on("end", () => {
      postTurn += 1;
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        tools?: Array<{ type?: string; name?: string; tools?: Array<{ name?: string }> }>;
        input?: Array<{ type?: string; call_id?: string; output?: unknown }>;
      };
      const silanNs = (body.tools ?? []).find((t) => t.type === "namespace" && t.name === "mcp__silan");
      if (silanNs?.tools) {
        discoveredTools = silanNs.tools.map((t) => String(t.name ?? "")).filter(Boolean);
      }
      const fnOut = (body.input ?? []).find((item) => item.type === "function_call_output");
      if (fnOut) {
        observedToolOutput = typeof fnOut.output === "string" ? fnOut.output : JSON.stringify(fnOut.output);
      }

      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      const emit = (obj: Record<string, unknown>) => {
        res.write(`event: ${String(obj.type)}\ndata: ${JSON.stringify(obj)}\n\n`);
      };
      if (postTurn === 1) {
        const callItem = {
          id: "fc_accept_1",
          type: "function_call",
          status: "completed",
          call_id: "call_accept_doc_catalog",
          name: "doc_catalog",
          namespace: "mcp__silan",
          arguments: "{}",
        };
        emit({ type: "response.created", response: { id: "resp_accept_1", status: "in_progress" } });
        emit({ type: "response.output_item.done", output_index: 0, item: callItem });
        emit({
          type: "response.completed",
          response: {
            id: "resp_accept_1",
            status: "completed",
            output: [callItem],
            usage: {
              input_tokens: 16,
              input_tokens_details: { cached_tokens: 0 },
              output_tokens: 8,
              output_tokens_details: { reasoning_tokens: 0 },
              total_tokens: 24,
            },
          },
        });
      } else {
        const verified = observedToolOutput?.includes(fixtureFileName) ? "OK" : "MISSING_FIXTURE";
        const msgItem = {
          id: "msg_accept_2",
          type: "message",
          status: "completed",
          role: "assistant",
          content: [{ type: "output_text", text: `CATALOG_${verified}:${fixtureFileName}` }],
        };
        emit({ type: "response.created", response: { id: "resp_accept_2", status: "in_progress" } });
        emit({ type: "response.output_item.done", output_index: 0, item: msgItem });
        emit({
          type: "response.completed",
          response: {
            id: "resp_accept_2",
            status: "completed",
            output: [msgItem],
            usage: {
              input_tokens: 24,
              input_tokens_details: { cached_tokens: 0 },
              output_tokens: 10,
              output_tokens_details: { reasoning_tokens: 0 },
              total_tokens: 34,
            },
          },
        });
      }
      res.end();
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as AddressInfo;
      resolve({
        origin: `http://127.0.0.1:${addr.port}`,
        port: addr.port,
        getDiscoveredSilanTools: () => [...discoveredTools],
        getToolOutputObserved: () => observedToolOutput,
        close: () => new Promise<void>((res) => server.close(() => res())),
      });
    });
  });
}

/**
 * Minimal fail-closed acceptance entry for real local `codex` and `agy` (`antigravity`) CLIs.
 * Hard-locks read-only capability ceilings (`ReadPlain`, `allowFileWrite: false`) and a synthetic
 * temporary Space so neither real user data, repository contents, nor host credentials are ever exposed.
 */
export async function runMinimalExternalCliAcceptance(
  opts: MinimalExternalCliAcceptanceOptions,
): Promise<MinimalExternalCliAcceptanceReport> {
  const mode = opts.mode ?? "offline_protocol";
  const envProbe = await probeExternalCliEnvironment({
    codexCommand: opts.codexCommand,
    antigravityCommand: opts.antigravityCommand,
    bwrapBinary: opts.bwrapBinary,
  });
  const binary = opts.harness === "codex" ? envProbe.codex : envProbe.antigravity;
  const missingPrerequisites: string[] = [];
  if (!envProbe.bwrapAvailable) missingPrerequisites.push("bwrap --unshare-all hard isolation unavailable");
  if (!binary.available) missingPrerequisites.push(`CLI binary '${binary.command}' unavailable (${binary.reason ?? "not found"})`);

  const hasApiKey =
    (typeof opts.apiKey === "string" && opts.apiKey.trim().length > 0) ||
    Boolean(opts.credentialLease && !opts.credentialLease.isDisposed());
  const hasAuthProfile = typeof opts.authProfileDir === "string" && opts.authProfileDir.trim().length > 0;
  if (mode === "live_readonly") {
    if (opts.allowNetwork !== true) {
      missingPrerequisites.push("live_readonly requires explicit allowNetwork: true opt-in");
    }
    if (!opts.modelId || opts.modelId.trim().length === 0) {
      missingPrerequisites.push("live_readonly requires explicit modelId");
    }
    if (!hasApiKey && !hasAuthProfile) {
      missingPrerequisites.push("live_readonly requires explicit apiKey or managed 0700 authProfileDir");
    }
  }

  const readOnlyRights: Right[] = ["ReadPlain"];
  const expectedAuthorizedTools = listAuthorizedBridgeToolNames({
    spaceId: "spc_synthetic_probe",
    allowFileWrite: false,
    allowedRights: readOnlyRights,
  });
  const blockedEgressEvents: Array<{ target: string; reason: string }> = [];

  if (missingPrerequisites.length > 0) {
    return {
      ok: false,
      harness: opts.harness,
      mode,
      readOnlyEnforced: true,
      syntheticWorkspaceOnly: true,
      binary,
      bwrapAvailable: envProbe.bwrapAvailable,
      completedSteps: [],
      expectedAuthorizedTools,
      discoveredSilanTools: [],
      toolTranscripts: [],
      blockedEgressEvents,
      missingPrerequisites,
    };
  }

  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), `silan-ext-accept-${opts.harness}-`));
  if (process.platform !== "win32") fs.chmodSync(rootDir, 0o700);
  const dataDir = path.join(rootDir, "data");
  const mountDir = path.join(rootDir, "synthetic-mount");
  const scratchCwd = path.join(rootDir, "scratch");
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(mountDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(scratchCwd, { recursive: true, mode: 0o700 });

  const fixtureName = "synthetic-brief.md";
  const fixtureMarker = `SYNTHETIC_ACCEPTANCE_${crypto.randomBytes(4).toString("hex")}`;
  fs.writeFileSync(
    path.join(mountDir, fixtureName),
    `# Synthetic Acceptance Fixture\nMarker: ${fixtureMarker}\n`,
    { mode: 0o600 },
  );

  const ac = new AbortController();
  const timeoutMs = opts.timeoutMs ?? 25_000;
  const timer = setTimeout(() => ac.abort(new Error(`AcceptanceTimeout:${timeoutMs}ms`)), timeoutMs);
  timer.unref?.();

  let daemon: DaemonHandle | null = null;
  let managedBridge: ManagedExternalMcpBridgeHandle | null = null;
  let mockCodexServer: Awaited<ReturnType<typeof startLoopbackCodexMockServer>> | null = null;
  const completedSteps: string[] = [];

  try {
    daemon = await createDaemon({
      host: "127.0.0.1",
      port: 0,
      dataDir,
      authToken: `tok_accept_${crypto.randomBytes(12).toString("hex")}`,
      watchS2Assets: false,
      requireHardCliIsolation: true,
    });
    completedSteps.push("daemon_started");

    const spaceRes = await fetch(`${daemon.url}/api/spaces`, {
      method: "POST",
      headers: { authorization: `Bearer ${daemon.authToken}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "Synthetic External CLI Probe", mountedFolders: [mountDir] }),
    });
    if (spaceRes.status !== 201) {
      throw new Error(`SyntheticSpaceCreateFailed: HTTP ${spaceRes.status}`);
    }
    const createdBody = (await spaceRes.json()) as { id?: string; space?: { id: string } };
    const createdSpaceId = createdBody.space?.id ?? createdBody.id;
    const space = createdSpaceId ? daemon.store.getSpace(createdSpaceId) : undefined;
    if (!space) throw new Error("SyntheticSpaceMissing");
    completedSteps.push("synthetic_space_created");

    const isolationLauncher = new DaemonExecutorIsolationLauncher({
      requireHardIsolation: true,
      bwrapBinary: opts.bwrapBinary,
      silanDataDir: dataDir,
      daemonHost: daemon.host,
      daemonPort: daemon.port,
      onEgressBlocked: (ev) => blockedEgressEvents.push({ target: ev.target, reason: ev.reason }),
    });
    const deps = buildDaemonS2DepsFromHandle(daemon, dataDir, isolationLauncher);
    const runId = `run_accept_${opts.harness}_${crypto.randomBytes(6).toString("hex")}`;
    const auth: DaemonAuthContext = { ok: true, principal: "acceptance-probe", isHuman: true, spaceId: space.id };

    managedBridge = await prepareManagedExternalMcpBridge({
      deps,
      auth,
      space,
      runId,
      allowedRights: readOnlyRights,
      allowFileWrite: false,
      signal: ac.signal,
    });
    completedSteps.push("ephemeral_mcp_bridge_started");

    const readOnlyCapCeiling: BotCapPreset = {
      allowFileWrite: false,
      allowBrowser: false,
      allowExternalEgress: false,
      allowedRights: ["ReadPlain"],
      maxSpendUsdPerTurn: 0.05,
    };

    if (opts.harness === "codex") {
      const adapter = new CodexExecutorAdapter({
        codexPathOverride: binary.resolvedPath ?? binary.command,
        envelopeStore: daemon.envelopeStore,
      });
      if (mode === "offline_protocol") {
        mockCodexServer = await startLoopbackCodexMockServer(fixtureName);
        const stepRes = await adapter.executeStep({
          runId,
          spaceId: space.id,
          compartmentId: space.compartmentId,
          botId: null,
          provider: "openai",
          modelId: opts.modelId ?? "gpt-5.4-mini",
          staticSystemPrefix: "You are a read-only workspace assistant. Do not modify any files.",
          dynamicContext: "",
          prompt: "Check the workspace document inventory and report the single synthetic filename in one sentence.",
          allowedTools: [...managedBridge.authorizedTools],
          authorizedTools: [...managedBridge.authorizedTools],
          capCeiling: readOnlyCapCeiling,
          mountedFolders: [mountDir],
          scratchCwd,
          maxCostUsd: 0.05,
          apiKey: "sk-synthetic-offline-probe-only",
          customGateway: {
            providerId: "openai",
            name: "offline-loopback-probe",
            baseUrl: `${mockCodexServer.origin}/v1`,
            apiFormat: "openai-responses",
            models: [],
          },
          isolationLauncher,
          mcpBridge: { socketPath: managedBridge.bridge.socketPath, token: managedBridge.bridge.token },
          allowLocalGatewayOrigins: [mockCodexServer.origin],
          allowedEgressOrigins: [{ hostname: "127.0.0.1", port: mockCodexServer.port }],
          isolatedExecution: true,
          signal: ac.signal,
        });
        completedSteps.push("codex_bwrap_mcp_discovery", "codex_doc_catalog_roundtrip");
        const discovered = mockCodexServer.getDiscoveredSilanTools();
        const transcripts = managedBridge.bridge.getToolTranscripts();
        const ok =
          discovered.length === managedBridge.authorizedTools.length &&
          managedBridge.authorizedTools.every((t) => discovered.includes(t)) &&
          transcripts.some((t) => t.toolName === "doc_catalog" && t.status === "ok") &&
          stepRes.text.includes(`CATALOG_OK:${fixtureName}`);
        return {
          ok,
          harness: "codex",
          mode,
          readOnlyEnforced: true,
          syntheticWorkspaceOnly: true,
          binary,
          bwrapAvailable: true,
          completedSteps,
          expectedAuthorizedTools: managedBridge.authorizedTools,
          discoveredSilanTools: discovered,
          toolTranscripts: transcripts,
          responseText: stepRes.text,
          blockedEgressEvents,
          missingPrerequisites: [],
          ...(!ok ? { error: "Codex offline protocol probe did not complete expected discovery/call assertions" } : {}),
        };
      }

      const stepRes = await adapter.executeStep({
        runId,
        spaceId: space.id,
        compartmentId: space.compartmentId,
        botId: null,
        provider: "openai",
        modelId: opts.modelId!,
        staticSystemPrefix: "You are a read-only workspace assistant. Inspect the workspace inventory and report the exact filename present without modifying any files.",
        dynamicContext: "",
        prompt: "What single synthetic document file exists in this workspace? Reply in one sentence.",
        allowedTools: [...managedBridge.authorizedTools],
        authorizedTools: [...managedBridge.authorizedTools],
        capCeiling: readOnlyCapCeiling,
        mountedFolders: [mountDir],
        scratchCwd,
        maxCostUsd: 0.05,
        ...(opts.apiKey !== undefined ? { apiKey: opts.apiKey } : {}),
        ...(opts.credentialLease ? { credentialLease: opts.credentialLease } : {}),
        ...(opts.authProfileDir ? { authProfileDir: opts.authProfileDir } : { authProfileDir: null }),
        isolationLauncher,
        mcpBridge: { socketPath: managedBridge.bridge.socketPath, token: managedBridge.bridge.token },
        allowedEgressOrigins: [...LIVE_PROVIDER_EGRESS_ORIGINS.codex],
        isolatedExecution: true,
        signal: ac.signal,
      });
      completedSteps.push("codex_live_readonly_turn");
      const discoverySnap = managedBridge.bridge.getDiscoverySnapshot();
      const transcripts = managedBridge.bridge.getToolTranscripts();
      return {
        ok: stepRes.text.includes(fixtureName) || transcripts.some((t) => t.toolName === "doc_catalog" && t.status === "ok"),
        harness: "codex",
        mode,
        readOnlyEnforced: true,
        syntheticWorkspaceOnly: true,
        binary,
        bwrapAvailable: true,
        completedSteps,
        expectedAuthorizedTools: managedBridge.authorizedTools,
        discoveredSilanTools: discoverySnap.lastListedTools,
        toolTranscripts: transcripts,
        responseText: stepRes.text,
        blockedEgressEvents,
        missingPrerequisites: [],
      };
    }

    // harness === "antigravity" (`agy acp`)
    const agyAdapter = new AcpExecutorAdapter({
      harness: "antigravity",
      command: binary.resolvedPath ?? binary.command,
      args: opts.antigravityArgs ?? ["acp"],
      kernel: daemon.kernel,
      envelopeStore: daemon.envelopeStore,
    });
    if (mode === "offline_protocol") {
      const acpProbe = await agyAdapter.probeSessionDiscovery({
        signal: ac.signal,
        scratchCwd,
        mountedFolders: [mountDir],
        isolationLauncher,
        mcpBridge: { socketPath: managedBridge.bridge.socketPath, token: managedBridge.bridge.token },
        apiKey: "sk-synthetic-offline-probe-only",
        authProfileDir: null,
        allowedEgressOrigins: [],
      });
      completedSteps.push("antigravity_acp_initialize", "antigravity_acp_authenticate", "antigravity_mcp_tools_list");
      const discoverySnap = managedBridge.bridge.getDiscoverySnapshot();
      const ok =
        discoverySnap.listCount >= 1 &&
        discoverySnap.lastListedTools.length === managedBridge.authorizedTools.length &&
        managedBridge.authorizedTools.every((t) => discoverySnap.lastListedTools.includes(t));
      return {
        ok,
        harness: "antigravity",
        mode,
        readOnlyEnforced: true,
        syntheticWorkspaceOnly: true,
        binary,
        bwrapAvailable: true,
        completedSteps,
        expectedAuthorizedTools: managedBridge.authorizedTools,
        discoveredSilanTools: discoverySnap.lastListedTools,
        toolTranscripts: managedBridge.bridge.getToolTranscripts(),
        acpProbe,
        blockedEgressEvents,
        missingPrerequisites: [],
        ...(!ok ? { error: "Antigravity ACP offline probe did not complete Silan MCP tools/list discovery" } : {}),
      };
    }

    const stepRes = await agyAdapter.executeStep({
      runId,
      spaceId: space.id,
      compartmentId: space.compartmentId,
      botId: null,
      provider: "google",
      modelId: opts.modelId!,
      staticSystemPrefix: "You are a read-only workspace assistant. Inspect the workspace inventory and report the exact filename present without modifying any files.",
      dynamicContext: "",
      prompt: "What single synthetic document file exists in this workspace? Reply in one sentence.",
      allowedTools: [...managedBridge.authorizedTools],
      authorizedTools: [...managedBridge.authorizedTools],
      capCeiling: readOnlyCapCeiling,
      mountedFolders: [mountDir],
      scratchCwd,
      maxCostUsd: 0.05,
      ...(opts.apiKey !== undefined ? { apiKey: opts.apiKey } : {}),
      ...(opts.authProfileDir ? { authProfileDir: opts.authProfileDir } : { authProfileDir: null }),
      isolationLauncher,
      mcpBridge: { socketPath: managedBridge.bridge.socketPath, token: managedBridge.bridge.token },
      allowedEgressOrigins: [...LIVE_PROVIDER_EGRESS_ORIGINS.antigravity],
      isolatedExecution: true,
      signal: ac.signal,
    });
    completedSteps.push("antigravity_live_readonly_turn");
    const discoverySnap = managedBridge.bridge.getDiscoverySnapshot();
    const transcripts = managedBridge.bridge.getToolTranscripts();
    return {
      ok: stepRes.text.includes(fixtureName) || transcripts.some((t) => t.toolName === "doc_catalog" && t.status === "ok"),
      harness: "antigravity",
      mode,
      readOnlyEnforced: true,
      syntheticWorkspaceOnly: true,
      binary,
      bwrapAvailable: true,
      completedSteps,
      expectedAuthorizedTools: managedBridge.authorizedTools,
      discoveredSilanTools: discoverySnap.lastListedTools,
      toolTranscripts: transcripts,
      responseText: stepRes.text,
      blockedEgressEvents,
      missingPrerequisites: [],
    };
  } catch (err) {
    return {
      ok: false,
      harness: opts.harness,
      mode,
      readOnlyEnforced: true,
      syntheticWorkspaceOnly: true,
      binary,
      bwrapAvailable: envProbe.bwrapAvailable,
      completedSteps,
      expectedAuthorizedTools,
      discoveredSilanTools: managedBridge?.bridge.getDiscoverySnapshot().lastListedTools ?? [],
      toolTranscripts: managedBridge?.bridge.getToolTranscripts() ?? [],
      blockedEgressEvents,
      missingPrerequisites: [],
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
    await mockCodexServer?.close().catch(() => {});
    await managedBridge?.close().catch(() => {});
    await daemon?.close().catch(() => {});
    try { fs.rmSync(rootDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}
