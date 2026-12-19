import type { Microkernel } from "../../../packages/kernel/src/index.ts";
import {
  MANAGED_BROWSER_PORT_ID,
  ManagedBrowserPort,
  MCP_CONNECTOR_PORT_ID,
  McpConnectorManager,
  type CompartmentEnvelopeStore,
  type NetDnsLookupFn,
} from "../../../packages/ports/src/index.ts";
import type { CredentialVault, OutputRedactor, PreSendSecretScanner } from "../../../packages/secrets/src/index.ts";
import type { DaemonStore } from "./store.ts";

/** Registers Ring-0 untrusted external-egress ports for Managed Browser and 1-Click MCP Connectors (`PR-B1`). */
export function registerWaveC2Ports(kernel: Microkernel): void {
  for (const id of [MANAGED_BROWSER_PORT_ID, MCP_CONNECTOR_PORT_ID]) {
    kernel.registerPort({
      id,
      kind: "stochastic",
      trusted: false,
      externalEgress: true,
      physicalCeiling: "irreversible",
      allowedProvenance: ["claimed", "inferred", "peer"],
    });
  }
}

export interface WaveC2Runtime {
  browserPort: ManagedBrowserPort;
  mcpManager: McpConnectorManager;
  teardownSpace: (spaceId: string) => Promise<void>;
  closeAll: () => Promise<void>;
}

/** Instantiates Zero-IPC ManagedBrowserPort and per-(connectorId, spaceId) McpConnectorManager. */
export function createWaveC2Runtime(params: {
  kernel: Microkernel;
  store: DaemonStore;
  vault: CredentialVault;
  envelopeStore: CompartmentEnvelopeStore;
  redactor: OutputRedactor;
  scanner: PreSendSecretScanner;
  getDaemonHost: () => string;
  getDaemonPort: () => number;
  dnsLookup?: NetDnsLookupFn;
  browserExecutablePath?: string;
  syncRedactor: () => void;
  nowMs: () => number;
}): WaveC2Runtime {
  const onEffectPrepared = (ev: { effectId: string; spaceId: string; portId: string; sinkId: string; witnessSha256: string }) => {
    params.store.emitEvent({
      type: "effect.prepared",
      spaceId: ev.spaceId,
      entityId: ev.effectId,
      authorityEpoch: params.kernel.getAuthorityEpoch(),
      payload: { portId: ev.portId, sinkId: ev.sinkId, witnessSha256: ev.witnessSha256 },
    });
  };
  const onEffectDispatched = (ev: { effectId: string; spaceId: string; portId: string; sinkId: string; state: string }) => {
    params.store.emitEvent({
      type: "effect.dispatched",
      spaceId: ev.spaceId,
      entityId: ev.effectId,
      authorityEpoch: params.kernel.getAuthorityEpoch(),
      payload: { portId: ev.portId, sinkId: ev.sinkId, state: ev.state },
    });
  };

  const browserPort = new ManagedBrowserPort({
    kernel: params.kernel,
    envelopeStore: params.envelopeStore,
    vault: params.vault,
    redactor: params.redactor,
    scanner: params.scanner,
    getDaemonHost: params.getDaemonHost,
    getDaemonPort: params.getDaemonPort,
    dnsLookup: params.dnsLookup,
    executablePath: params.browserExecutablePath,
    onEffectPrepared,
    onEffectDispatched,
    nowMs: params.nowMs,
  });

  const mcpManager = new McpConnectorManager({
    kernel: params.kernel,
    envelopeStore: params.envelopeStore,
    vault: params.vault,
    redactor: params.redactor,
    scanner: params.scanner,
    getDaemonHost: params.getDaemonHost,
    getDaemonPort: params.getDaemonPort,
    dnsLookup: params.dnsLookup,
    onVaultChange: params.syncRedactor,
    onEffectPrepared,
    onEffectDispatched,
    nowMs: params.nowMs,
  });

  return {
    browserPort,
    mcpManager,
    async teardownSpace(spaceId: string): Promise<void> {
      await Promise.allSettled([
        browserPort.teardownSpace(spaceId),
        mcpManager.disconnectAllForSpace(spaceId),
      ]);
    },
    async closeAll(): Promise<void> {
      await Promise.allSettled([
        browserPort.closeAll(),
        mcpManager.closeAll(),
      ]);
    },
  };
}
