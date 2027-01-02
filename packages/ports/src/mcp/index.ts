import crypto from "node:crypto";
import fs from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Tool as McpTool } from "@modelcontextprotocol/sdk/types.js";
import { toKernelTaintLabels } from "../../../cognition/src/s2-taint-lattice.ts";
import type { BotCapPreset, McpConnectorConfig, S2TaintState } from "../../../contracts/src/index.ts";
import type { Microkernel } from "../../../kernel/src/index.ts";
import { scrubSecretPatterns, type CredentialVault, type OutputRedactor, type PreSendSecretScanner } from "../../../secrets/src/index.ts";
import type { CompartmentEnvelopeStore } from "../effects/envelope-store.ts";
import { createSsrfSafeFetch, type NetDnsLookupFn } from "../net/index.ts";
import { revokeMcpOAuthSpaceSecrets, runMcpOAuthStep, SpaceVaultOAuthClientProvider } from "./oauth-provider.ts";
import { classifyMcpToolCall, computeMcpArgsWitnessSha256, type McpToolAnnotationsHint } from "./policy-mapper.ts";
import {
  buildScopedMcpTransport,
  computeConnectorTargetDigest,
  MCP_CONNECTOR_PORT_ID,
  MCP_EXTERNAL_SINK_ID,
  McpPortError,
  mintMcpEffectCap,
  sha256Hex,
} from "./transport-builder.ts";

export * from "./policy-mapper.ts";
export * from "./presets.ts";
export * from "./oauth-provider.ts";
export { MCP_CONNECTOR_PORT_ID, MCP_EXTERNAL_SINK_ID, McpPortError };

const instanceKey = (connectorId: string, spaceId: string): string => `${connectorId}::${spaceId}`;

export interface McpConnectorManagerOptions {
  kernel: Microkernel;
  envelopeStore: CompartmentEnvelopeStore;
  vault: CredentialVault;
  redactor?: OutputRedactor;
  scanner?: PreSendSecretScanner;
  getDaemonHost: () => string;
  getDaemonPort: () => number;
  dnsLookup?: NetDnsLookupFn;
  onVaultChange?: () => void;
  onEffectPrepared?: (ev: { effectId: string; spaceId: string; portId: string; sinkId: string; witnessSha256: string }) => void;
  onEffectDispatched?: (ev: { effectId: string; spaceId: string; portId: string; sinkId: string; state: string }) => void;
  nowMs?: () => number;
}

interface ScopedMcpInstance {
  connectorId: string;
  spaceId: string;
  transportKind: "stdio" | "streamable_http";
  client: Client;
  transport: StdioClientTransport | StreamableHTTPClientTransport;
  pid: number | null;
  tempCwd: string | null;
  authorityEpoch: number;
  tools: McpTool[];
  targetDigest: string;
}

/**
 * Production Universal MCP Connector Manager strictly isolated per `(connectorId, spaceId)`.
 * Never shares `stdio` child processes, `streamable_http` sessions, OAuth tokens, or credential leases across Spaces.
 */
export class McpConnectorManager {
  private readonly opts: McpConnectorManagerOptions;
  private readonly nowMs: () => number;
  private readonly instances = new Map<string, ScopedMcpInstance>();
  private readonly oauthProviders = new Map<string, SpaceVaultOAuthClientProvider>();

  constructor(opts: McpConnectorManagerOptions) {
    this.opts = opts;
    this.nowMs = opts.nowMs ?? (() => Date.now());
  }

  private redact(text: string, callerRedactor?: OutputRedactor): string {
    let out = text;
    if (callerRedactor && callerRedactor.size() > 0) out = callerRedactor.redactText(out);
    if (this.opts.redactor && this.opts.redactor.size() > 0) {
      out = callerRedactor ? this.opts.redactor.redactText(out, { anonymous: true }) : this.opts.redactor.redactText(out);
    }
    return scrubSecretPatterns(out, this.opts.scanner);
  }

  private buildSsrfFetch(localAllowlist?: readonly string[]) {
    return createSsrfSafeFetch({
      daemonHost: this.opts.getDaemonHost(),
      daemonPort: this.opts.getDaemonPort(),
      localAllowlist,
      dnsLookup: this.opts.dnsLookup,
    });
  }

  private getOrCreateOAuthProvider(
    connector: McpConnectorConfig,
    spaceId: string,
    opts?: { redirectUri?: string; localAllowlist?: readonly string[]; forceRefresh?: boolean },
  ): SpaceVaultOAuthClientProvider {
    const key = instanceKey(connector.id, spaceId);
    const existing = this.oauthProviders.get(key);
    if (existing && !opts?.redirectUri && !opts?.forceRefresh) return existing;
    const provider = new SpaceVaultOAuthClientProvider({
      connectorId: connector.id,
      spaceId,
      vault: this.opts.vault,
      oauthConfig: connector.oauthConfig,
      redirectUri: opts?.redirectUri,
      ssrfPolicy: {
        daemonHost: this.opts.getDaemonHost(),
        daemonPort: this.opts.getDaemonPort(),
        localAllowlist: opts?.localAllowlist,
        dnsLookup: this.opts.dnsLookup,
      },
      onVaultChange: this.opts.onVaultChange,
      nowMs: this.nowMs,
    });
    this.oauthProviders.set(key, provider);
    return provider;
  }

  async startOAuth(params: {
    connector: McpConnectorConfig;
    spaceId: string;
    redirectUri?: string;
    scope?: string;
    localAllowlist?: readonly string[];
  }): Promise<{ result: "AUTHORIZED" | "REDIRECT"; authorizationUrl?: string; state?: string }> {
    const { connector, spaceId, redirectUri, scope, localAllowlist } = params;
    if (connector.transport !== "streamable_http" || !connector.endpointUrl) {
      throw new McpPortError("OAuthNotSupported", "OAuth is only supported for streamable_http connectors", 400);
    }
    const provider = this.getOrCreateOAuthProvider(connector, spaceId, { redirectUri, localAllowlist, forceRefresh: true });
    provider.issueState();
    return runMcpOAuthStep({ provider, serverUrl: connector.endpointUrl, fetchFn: this.buildSsrfFetch(localAllowlist), scope });
  }

  async completeOAuthCallback(params: {
    connector: McpConnectorConfig;
    spaceId: string;
    code: string;
    state: string;
    localAllowlist?: readonly string[];
  }): Promise<{ authorized: boolean }> {
    const { connector, spaceId, code, state, localAllowlist } = params;
    if (connector.transport !== "streamable_http" || !connector.endpointUrl) {
      throw new McpPortError("OAuthNotSupported", "OAuth callback requires streamable_http connector", 400);
    }
    const provider = this.oauthProviders.get(instanceKey(connector.id, spaceId));
    if (!provider || !provider.consumeAndVerifyState(state)) {
      throw new McpPortError("InvalidOAuthState", "OAuth state token is invalid, expired, or already used", 400);
    }
    const res = await runMcpOAuthStep({ provider, serverUrl: connector.endpointUrl, fetchFn: this.buildSsrfFetch(localAllowlist), authorizationCode: code });
    return { authorized: res.result === "AUTHORIZED" };
  }

  async connect(
    connector: McpConnectorConfig,
    spaceId: string,
    opts?: { localAllowlist?: readonly string[] },
  ): Promise<{ connected: true; connectorId: string; spaceId: string; pid: number | null; toolCount: number }> {
    if (connector.lifecycleState !== "active") throw new McpPortError("ConnectorInactive", `Connector '${connector.id}' is ${connector.lifecycleState}`, 409);
    if (!connector.allowedSpaceIds.includes(spaceId)) throw new McpPortError("ConnectorNotAttachedToSpace", `Connector '${connector.id}' is not attached to space '${spaceId}'`, 403);
    await this.disconnect(connector.id, spaceId, { keepOAuthProvider: true });

    const key = instanceKey(connector.id, spaceId);
    const targetDigest = computeConnectorTargetDigest(connector);
    const authorityEpoch = this.opts.kernel.getAuthorityEpoch();
    const authProvider = connector.transport === "streamable_http" && connector.oauthConfig
      ? this.getOrCreateOAuthProvider(connector, spaceId, { localAllowlist: opts?.localAllowlist })
      : undefined;

    const { transport, tempCwd } = await buildScopedMcpTransport({
      connector, spaceId, vault: this.opts.vault,
      daemonHost: this.opts.getDaemonHost(), daemonPort: this.opts.getDaemonPort(),
      localAllowlist: opts?.localAllowlist, dnsLookup: this.opts.dnsLookup, authProvider,
    });
    const client = new Client({ name: `silan-mcp-${spaceId}`, version: "2.0.0-alpha.7" });
    try {
      await client.connect(transport);
      const pid = transport instanceof StdioClientTransport ? transport.pid : null;
      const listed = await client.listTools();
      this.instances.set(key, {
        connectorId: connector.id, spaceId, transportKind: connector.transport, client, transport,
        pid, tempCwd, authorityEpoch, tools: listed.tools, targetDigest,
      });
      return { connected: true, connectorId: connector.id, spaceId, pid, toolCount: listed.tools.length };
    } catch (err) {
      await client.close().catch(() => {});
      await transport.close().catch(() => {});
      if (tempCwd) fs.rmSync(tempCwd, { recursive: true, force: true });
      throw err;
    }
  }

  getConnectionInfo(connectorId: string, spaceId: string): { connected: boolean; pid: number | null; toolCount: number } {
    const inst = this.instances.get(instanceKey(connectorId, spaceId));
    return inst ? { connected: true, pid: inst.pid, toolCount: inst.tools.length } : { connected: false, pid: null, toolCount: 0 };
  }

  async listTools(connectorId: string, spaceId: string): Promise<McpTool[]> {
    const inst = this.instances.get(instanceKey(connectorId, spaceId));
    if (!inst) throw new McpPortError("ConnectorNotConnected", `Connector '${connectorId}' is not connected for space '${spaceId}'`, 409);
    if (this.opts.kernel.getAuthorityEpoch() !== inst.authorityEpoch) {
      await this.disconnect(connectorId, spaceId);
      throw new McpPortError("RevokedByAuthorityEpoch", "MCP session revoked after authority epoch change", 409);
    }
    const listed = await inst.client.listTools();
    inst.tools = listed.tools;
    return listed.tools;
  }

  private formatRedactedToolResult(raw: unknown, callerRedactor?: OutputRedactor): { content: unknown; resultSha256: string } {
    let out = JSON.stringify(raw ?? {});
    if (callerRedactor && callerRedactor.size() > 0) out = callerRedactor.redactText(out);
    if (this.opts.redactor && this.opts.redactor.size() > 0) {
      out = callerRedactor ? this.opts.redactor.redactText(out, { anonymous: true }) : this.opts.redactor.redactText(out);
    }
    const redactedText = scrubSecretPatterns(out, this.opts.scanner);
    let parsed: unknown = redactedText;
    try { parsed = JSON.parse(redactedText); } catch { /* keep string */ }
    return { content: parsed, resultSha256: sha256Hex(redactedText) };
  }

  async invokeTool(params: {
    connector: McpConnectorConfig;
    spaceId: string;
    compartmentId: string;
    toolName: string;
    args: Record<string, unknown>;
    capCeiling?: BotCapPreset;
    redactor?: OutputRedactor;
    taintLabels?: readonly string[];
    s2TaintState?: S2TaintState;
  }): Promise<Record<string, unknown>> {
    const { connector, spaceId, compartmentId, toolName, args, capCeiling, redactor, taintLabels, s2TaintState } = params;
    if (!connector.allowedSpaceIds.includes(spaceId)) throw new McpPortError("ConnectorNotAttachedToSpace", "Connector not attached to space", 403);
    const inst = this.instances.get(instanceKey(connector.id, spaceId));
    if (!inst) throw new McpPortError("ConnectorNotConnected", `Connector '${connector.id}' not connected for space '${spaceId}'`, 409);
    if (this.opts.kernel.getAuthorityEpoch() !== inst.authorityEpoch) {
      await this.disconnect(connector.id, spaceId);
      throw new McpPortError("RevokedByAuthorityEpoch", "MCP session revoked after authority epoch change", 409);
    }
    const targetDigest = computeConnectorTargetDigest(connector);
    if (inst.targetDigest !== targetDigest) {
      await this.disconnect(connector.id, spaceId);
      throw new McpPortError("ConnectorConfigChanged", "MCP connector configuration changed; reconnect required", 409);
    }
    if (this.opts.scanner && !this.opts.scanner.scan(JSON.stringify(args)).clean) {
      throw new McpPortError("OutboundSecretBlocked", "Outbound MCP tool arguments contain a detected secret", 403);
    }

    const toolMeta = inst.tools.find((t) => t.name === toolName);
    const decision = classifyMcpToolCall({
      toolName, annotations: toolMeta?.annotations as McpToolAnnotationsHint | undefined,
      transport: connector.transport,
      trustTier: connector.trustTier, toolPolicy: connector.toolPolicy, allowedTools: connector.allowedTools, capCeiling,
    });
    if (!decision.allowed) throw new McpPortError(decision.reason, `MCP tool '${toolName}' blocked: ${decision.reason}`, 403);

    const explicitTaintLabels: string[] = [];
    const seenTaint = new Set<string>();
    const addTaintLabel = (label: string) => {
      const clean = label.trim();
      if (!clean || seenTaint.has(clean)) return;
      seenTaint.add(clean);
      explicitTaintLabels.push(clean);
    };
    if (s2TaintState) {
      for (const lbl of toKernelTaintLabels(s2TaintState)) addTaintLabel(lbl);
    }
    if (taintLabels) {
      for (const lbl of taintLabels) {
        if (typeof lbl === "string") addTaintLabel(lbl);
      }
    }
    const effectiveTaintLabels = explicitTaintLabels.length > 0 ? explicitTaintLabels : ["space_context"];
    const isRemoteOrThirdParty = connector.transport === "streamable_http" || connector.trustTier === "third_party";
    const hasSpacePrivateTaint =
      s2TaintState?.confidentiality === "space_private" || explicitTaintLabels.includes("space_private");
    const requiresTainted2PC =
      s2TaintState?.integrity === "external_untrusted" ||
      explicitTaintLabels.includes("external_untrusted") ||
      (isRemoteOrThirdParty && hasSpacePrivateTaint);

    if (decision.requires2PC || requiresTainted2PC) {
      const witnessSha256 = computeMcpArgsWitnessSha256({ connectorId: connector.id, spaceId, toolName, args, targetDigest });
      const effectId = `eff_mcp_${crypto.randomUUID().slice(0, 12)}`;
      const prepared = this.opts.kernel.prepareExternalEffect({
        effectId, portId: MCP_CONNECTOR_PORT_ID, declaredClass: decision.requires2PC ? "irreversible" : decision.effectClass,
        mutexTuple: sha256Hex(`${spaceId}:${MCP_EXTERNAL_SINK_ID}:${connector.id}:${witnessSha256}`),
        sinkId: MCP_EXTERNAL_SINK_ID, idempotent: false, probeMode: "monotonic_cursor",
        preWatermark: `sha256:${witnessSha256}`, payload: { witnessSha256 },
        cap: mintMcpEffectCap(this.opts.kernel, spaceId, compartmentId), cost: { money: 0 },
        taintLabels: effectiveTaintLabels, authorizedByHuman: false,
      });
      const reason = decision.requires2PC ? decision.reason : "TaintedExternalEgressRequires2PC";
      const safeSummary = this.redact(`MCP tool '${toolName}' on connector '${connector.label}'`, redactor).slice(0, 500);
      this.opts.envelopeStore.saveEffectEnvelope({
        version: 1, effectId, spaceId, compartmentId, portId: MCP_CONNECTOR_PORT_ID, sinkId: MCP_EXTERNAL_SINK_ID,
        effectClass: prepared.effectiveClass === "pure_read" ? "irreversible" : prepared.effectiveClass,
        summary: safeSummary, witnessSha256,
        payload: { connectorId: connector.id, toolName, args, targetDigest, reason, taintLabels: effectiveTaintLabels },
        createdAtMs: this.nowMs(),
      });
      this.opts.onEffectPrepared?.({ effectId, spaceId, portId: MCP_CONNECTOR_PORT_ID, sinkId: MCP_EXTERNAL_SINK_ID, witnessSha256 });
      return {
        staged: true,
        effectId,
        state: prepared.state,
        effectClass: prepared.effectiveClass,
        reason,
        taintLabels: effectiveTaintLabels,
        witnessSha256,
        summary: safeSummary,
      };
    }

    const formatted = this.formatRedactedToolResult(await inst.client.callTool({ name: toolName, arguments: args }), redactor);
    return { executed: true, effectClass: decision.effectClass, reason: decision.reason, result: formatted.content, resultSha256: formatted.resultSha256 };
  }

  async dispatchStagedTool(params: {
    connector: McpConnectorConfig;
    spaceId: string;
    compartmentId: string;
    effectId: string;
    overrideArgs?: Record<string, unknown>;
    redactor?: OutputRedactor;
  }): Promise<{ effectId: string; state: string; witnessSha256: string; result: unknown; resultSha256: string }> {
    const { connector, spaceId, compartmentId, effectId, overrideArgs, redactor } = params;
    const effect = this.opts.kernel.getEffect(effectId);
    if (!effect) throw new McpPortError("EffectNotFound", `Effect '${effectId}' not found`, 404);
    if (effect.port_id !== MCP_CONNECTOR_PORT_ID) throw new McpPortError("EffectPortMismatch", "Effect port mismatch", 409);
    if (effect.state !== "Authorized") throw new McpPortError("EffectNotAuthorized", `Effect state is '${String(effect.state)}'`, 409);
    if (Number(effect.authorize_epoch) !== this.opts.kernel.getAuthorityEpoch()) {
      const revoked = await this.opts.kernel.dispatchExternalEffect(effectId, async () => ({ ok: false }));
      throw new McpPortError("RevokedPreDispatch", `Effect revoked: ${revoked.outcomeDetail ?? "authority_epoch changed"}`, 409);
    }

    const envelope = this.opts.envelopeStore.loadEffectEnvelope(spaceId, compartmentId, effectId);
    const payload = envelope.payload as { connectorId: string; toolName: string; args: Record<string, unknown> };
    const effectiveArgs = overrideArgs ?? payload.args;
    const liveTargetDigest = computeConnectorTargetDigest(connector);
    const liveWitnessSha256 = computeMcpArgsWitnessSha256({
      connectorId: connector.id, spaceId, toolName: payload.toolName, args: effectiveArgs, targetDigest: liveTargetDigest,
    });
    if (payload.connectorId !== connector.id || liveWitnessSha256 !== envelope.witnessSha256) {
      this.opts.kernel.cancelEffect(effectId);
      throw new McpPortError("PreDispatchStateDrifted", "MCP tool arguments or connector config drifted before dispatch; Ring-0 effect cancelled", 409);
    }
    const inst = this.instances.get(instanceKey(connector.id, spaceId));
    if (!inst || inst.targetDigest !== liveTargetDigest) {
      if (inst) await this.disconnect(connector.id, spaceId);
      this.opts.kernel.cancelEffect(effectId);
      throw new McpPortError("ConnectorNotConnected", `Connector '${connector.id}' disconnected or config drifted before dispatch`, 409);
    }

    let formatted = { content: null as unknown, resultSha256: sha256Hex("") };
    const disp = await this.opts.kernel.dispatchExternalEffect(effectId, async () => {
      formatted = this.formatRedactedToolResult(await inst.client.callTool({ name: payload.toolName, arguments: effectiveArgs }), redactor);
      return { ok: true, witness: { witnessSha256: liveWitnessSha256, resultSha256: formatted.resultSha256 } };
    });
    this.opts.onEffectDispatched?.({ effectId, spaceId, portId: MCP_CONNECTOR_PORT_ID, sinkId: MCP_EXTERNAL_SINK_ID, state: disp.state });
    if (disp.outcomeDetail === "RevokedPreDispatch" || disp.outcomeDetail === "LeaseExpiredPreDispatch") {
      throw new McpPortError(disp.outcomeDetail, `Dispatch blocked by Ring-0: ${disp.outcomeDetail}`, 409);
    }
    return { effectId, state: disp.state, witnessSha256: liveWitnessSha256, result: formatted.content, resultSha256: formatted.resultSha256 };
  }

  async disconnect(connectorId: string, spaceId: string, opts?: { keepOAuthProvider?: boolean }): Promise<boolean> {
    const key = instanceKey(connectorId, spaceId);
    if (!opts?.keepOAuthProvider) this.oauthProviders.delete(key);
    const inst = this.instances.get(key);
    if (!inst) return false;
    this.instances.delete(key);
    await inst.client.close().catch(() => {});
    await inst.transport.close().catch(() => {});
    if (inst.tempCwd) fs.rmSync(inst.tempCwd, { recursive: true, force: true });
    return true;
  }

  async disconnectAllForSpace(spaceId: string): Promise<number> {
    const matching = [...this.instances.values()].filter((i) => i.spaceId === spaceId);
    for (const [k] of [...this.oauthProviders.entries()]) if (k.endsWith(`::${spaceId}`)) this.oauthProviders.delete(k);
    for (const inst of matching) await this.disconnect(inst.connectorId, inst.spaceId);
    return matching.length;
  }

  async disconnectAllForConnector(connectorId: string): Promise<number> {
    const matching = [...this.instances.values()].filter((i) => i.connectorId === connectorId);
    for (const [k] of [...this.oauthProviders.entries()]) if (k.startsWith(`${connectorId}::`)) this.oauthProviders.delete(k);
    for (const inst of matching) await this.disconnect(inst.connectorId, inst.spaceId);
    return matching.length;
  }

  invalidateCredentialsForSpace(connectorId: string, spaceId: string): void {
    const key = instanceKey(connectorId, spaceId);
    const provider = this.oauthProviders.get(key);
    if (provider) {
      provider.invalidateCredentials("all");
      this.oauthProviders.delete(key);
    }
    revokeMcpOAuthSpaceSecrets(this.opts.vault, connectorId, spaceId, this.opts.onVaultChange);
  }

  invalidateCredentialsForConnector(connectorId: string, spaceIds: readonly string[]): void {
    const seenSpaces = new Set<string>(spaceIds);
    for (const [k, provider] of [...this.oauthProviders.entries()]) {
      if (k.startsWith(`${connectorId}::`)) {
        seenSpaces.add(provider.spaceId);
        provider.invalidateCredentials("all");
        this.oauthProviders.delete(k);
      }
    }
    for (const spaceId of seenSpaces) {
      revokeMcpOAuthSpaceSecrets(this.opts.vault, connectorId, spaceId, this.opts.onVaultChange);
    }
  }

  async closeAll(): Promise<void> {
    for (const inst of [...this.instances.values()]) await this.disconnect(inst.connectorId, inst.spaceId);
    this.oauthProviders.clear();
  }
}
