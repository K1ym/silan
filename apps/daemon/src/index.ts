import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { CognitiveRuntime, createPreferenceRecorder } from "../../../packages/cognition/src/index.ts";
import { Microkernel } from "../../../packages/kernel/src/index.ts";
import { AudioMemoPort } from "../../../packages/ports/src/audio/index.ts";
import { WebClipperPort } from "../../../packages/ports/src/clipper/index.ts";
import { ImeEventInbox, ImePairingService } from "../../../packages/ports/src/ime/index.ts";
import { ConnectorOAuthManager } from "../../../packages/ports/src/index.ts";
import { createModelPort, type ModelPort } from "../../../packages/ports/src/model/index.ts";
import { CredentialVault, KekManager, PreSendSecretScanner } from "../../../packages/secrets/src/index.ts";
import { createAuthVerifier, createSessionAwareAuthenticator, isLoopbackHost, loadOrCreateLocalToken } from "./auth.ts";
import {
  attachDaemonWsUpgrade,
  createInitialPurgeCounters,
  createRedactorManager,
  createSharedSpaceStoreWithBootRecovery,
  initializeCognitionStores,
  initializeSharedSpaceRuntime,
  registerDaemonPorts,
  sweepShreddedSharedRecordsOnStartup,
  type DaemonCognitionStores,
} from "./bootstrap-stores.ts";
import type { SharedSpaceStore } from "./store-shared-spaces.ts";
import { abortCollaborationsForTarget, createWaveC1Runtime } from "./collaboration-bootstrap.ts";
import { abortS2RunsForTarget, createDaemonS2Factories, recoverIncompleteS2BatchesOnStartup } from "./s2-tool-backend.ts";
import { createReadOnlyFolderSnapshotProvider } from "./folder-snapshot.ts";
import { createNodeHonoHandler, normalizeOriginConfig } from "./http-bridge.ts";
import type { DaemonLockHandle } from "./lock.ts";
import { acquireDaemonLock } from "./lock.ts";
import { recoverPendingShredsOnStartup } from "./isolated-cascade.ts";
import { PrimaryNodeHub, rehydrateExecutionNodePorts } from "./node-hub.ts";
import { deriveActorId, executeCompartmentShred } from "./route-helpers.ts";
import { createDaemonRouter } from "./routes.ts";
import { pausePlansOnAuthorityFlip } from "./routes-plans.ts";
import { revokeTrustCellsOnFlip } from "./routes-trust-cells.ts";
import { BrowserSessionManager } from "./session-auth.ts";
import {
  hydrateRuntimeModelSettings,
  readEffectiveRuntimeModelSettings,
} from "./store-settings.ts";
import { DaemonStore } from "./store.ts";
import type { ActiveCollaborationAbort, ActiveS2RunAbort, DaemonAuthRequest, DaemonConfig, DaemonHandle, DaemonRouterDeps, DaemonStartupReport, PendingTrustEffectMeta, StartupPhase } from "./types.ts";
import { DAEMON_PORT_ID, SYSTEM_AUDIT_COMPARTMENT } from "./types.ts";
import { createWaveC2Runtime, type WaveC2Runtime } from "./wavec2-bootstrap.ts";
import { WsHub } from "./ws-hub.ts";

export * from "./auth.ts";
export * from "./http-bridge.ts";
export * from "./session-auth.ts";
export * from "./store.ts";
export * from "./types.ts";

/**
 * Single-authoritative Silan Daemon host (Hono HTTP + ws).
 * Enforces strict startup sequence:
 *   1. Open Ring-0 (schema v2)
 *   2. Unlock persisted 0600 KEKs into Ring-0
 *   3. validateChain() (fail-closed before port bind)
 *   4. reconcileFileEffects()
 *   5. Bind HTTP/WS listener (loopback-only by default, authenticated)
 */
export async function createDaemon(config: DaemonConfig): Promise<DaemonHandle> {
  const host = config.host ?? "127.0.0.1";
  const requestedPort = config.port ?? 4731;
  if (!isLoopbackHost(host) && !config.allowNonLoopback) {
    throw new Error(
      `NonLoopbackBindRefused: refusing to bind '${host}' without allowNonLoopback: true`,
    );
  }
  if (!isLoopbackHost(host) && !config.authToken && !config.authenticator) {
    throw new Error(
      `NonLoopbackAuthRequired: non-loopback bind requires explicit authToken or authenticator`,
    );
  }

  const originConfig = normalizeOriginConfig({
    trustedProxies: config.trustedProxies,
    publicOrigin: config.publicOrigin,
    allowedOrigins: config.allowedOrigins,
  });

  const dataDir = path.resolve(config.dataDir);
  fs.mkdirSync(dataDir, { recursive: true });
  const daemonLock: DaemonLockHandle = acquireDaemonLock(dataDir);
  const nowMs = () => config.clock?.wallNowMs() ?? Date.now();
  const sessionManager = new BrowserSessionManager({ nowMs });

  const phases: StartupPhase[] = [];
  const recordPhase = (phase: StartupPhase) => {
    phases.push(phase);
    config.onStartupPhase?.(phase);
  };

  let kernel: Microkernel | null = null;
  let kekManager: KekManager | null = null;
  let vault: CredentialVault | null = null;
  let store: DaemonStore | null = null;
  let cogStores: DaemonCognitionStores | null = null;
  let imePairing: ImePairingService | null = null;
  let imeInbox: ImeEventInbox | null = null;
  let clipperPort: WebClipperPort | null = null;
  let wsHub: WsHub | null = null;
  let waveC2: WaveC2Runtime | null = null;
  let nodeHub: PrimaryNodeHub | null = null;
  let sharedSpaceHubClose: (() => void) | null = null;
  let server: http.Server | null = null;
  const activeIsolatedRunAborts = new Map<string, AbortController>();
  const activeCollaborationLocks = new Set<string>();
  const activeCollaborationAborts = new Map<string, ActiveCollaborationAbort>();
  const activeS2RunAborts = new Map<string, ActiveS2RunAbort>();
  const activeConnectorAborts = new Map<string, { spaceId: string; accountId: string; controller: AbortController }>();
  const pendingTrustEffectMeta = new Map<string, PendingTrustEffectMeta>();
  const scanner = new PreSendSecretScanner();
  const redactorMgr = createRedactorManager(() => vault, scanner);
  const { redactor, leakFirewall, syncRedactor, getRedactorForAuth, getRedactorForSpace, getLeakFirewallForAuth, getLeakFirewallForSpace, getScannerForSpace } = redactorMgr;

  const closeAllStores = () => {
    redactorMgr.clearAll();
    leakFirewall.clearKnownSecrets();
    pendingTrustEffectMeta.clear();
    sessionManager.clear();
    clipperPort?.close();
    imeInbox?.close();
    imePairing?.close();
    cogStores?.close();
    kekManager?.close();
    vault?.close();
    store?.close();
    kernel?.close();
    daemonLock.release();
  };

  const cleanupOnAbort = async () => {
    for (const ctrl of activeIsolatedRunAborts.values()) ctrl.abort(new Error("DaemonShuttingDown"));
    activeIsolatedRunAborts.clear();
    for (const entry of activeCollaborationAborts.values()) entry.controller.abort(new Error("DaemonShuttingDown"));
    activeCollaborationAborts.clear();
    for (const entry of activeS2RunAborts.values()) entry.controller.abort(new Error("DaemonShuttingDown"));
    activeS2RunAborts.clear();
    for (const entry of activeConnectorAborts.values()) entry.controller.abort(new Error("DaemonShuttingDown"));
    activeConnectorAborts.clear();
    sharedSpaceHubClose?.();
    if (nodeHub) await nodeHub.closeAll().catch(() => {});
    if (waveC2) await waveC2.closeAll().catch(() => {});
    if (wsHub) await wsHub.closeAll().catch(() => {});
    if (server && server.listening) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    closeAllStores();
  };

  try {
    // Phase 1: Open Ring-0 Microkernel (schema v2)
    recordPhase("open_kernel");
    kernel = new Microkernel({
      ...config.kernelConfig,
      resourceLimits: { ...config.kernelConfig?.resourceLimits, disclosure: Math.max(4096, config.kernelConfig?.resourceLimits?.disclosure ?? 4096) },
      dir: dataDir,
      clock: config.clock,
    });
    registerDaemonPorts(kernel);

    // Phase 2: Unlock persistent 0600 KEKs into Ring-0
    recordPhase("unlock_kek");
    kekManager = new KekManager({
      dataDir,
      passphrase: config.kekPassphrase,
      masterKey: config.kekMasterKey,
      defaultTtlMs: config.kekTtlMs,
      nowMs,
    });
    const { unlockedKekIds } = kekManager.unlockIntoKernel(kernel, {
      ttlMs: config.kekTtlMs,
      ensureCompartments: [SYSTEM_AUDIT_COMPARTMENT],
    });

    // Phase 3: Validate Ring-0 hash chain (fail closed — never bind transport on corrupt chain)
    recordPhase("validate_chain");
    const chainResult = kernel.validateChain();
    if (!chainResult.valid) {
      throw new Error(`ChainValidationFailed: brokenAt=${chainResult.brokenAt ?? "unknown"}`);
    }

    // Phase 4: Reconcile any in-flight Ring-0 file effects before accepting requests
    recordPhase("reconcile_file_effects");
    const reconciledEffects = kernel.reconcileFileEffects({
      auditCompartment: SYSTEM_AUDIT_COMPARTMENT,
      auditPortId: DAEMON_PORT_ID,
    });

    // Initialize DaemonStore, Ring-1.5 Projection Stores, CognitiveRuntime, ModelPort, Vault & Auth
    store = new DaemonStore({
      dataDir,
      nowMs,
      initialBudget: config.spendBudget,
    });
    rehydrateExecutionNodePorts(kernel, store);

    let sharedSpacesRef: SharedSpaceStore | undefined;
    const purgeCountersRef = createInitialPurgeCounters();
    cogStores = initializeCognitionStores({
      dataDir,
      store,
      nowMs,
      purgeCountersRef,
      onExtraPurgeInTx: (cmpId) => sharedSpacesRef?.purgeCognitionInTx(cmpId, store?.getSpaceByCompartment(cmpId)?.id),
    });
    const {
      memoryStore,
      synthesisStore,
      tensionStore,
      noteStore,
      commitmentStore,
      marginNoteStore,
      deliberationSearchStore,
      planStore,
      playbookStore,
      trustCellStore,
    } = cogStores;
    const activeStoreRef = store;

    const activeKernelRef = kernel;
    const activeDelibSearchRef = deliberationSearchStore;
    const cognitiveRuntime = new CognitiveRuntime({
      nowMs,
      onAuthorityFlip: (event) => {
        if (!event.allowAuthorityEpochBump) return null;
        const currentDlb = activeStoreRef.getDeliberation(event.deliberationId);
        if (!currentDlb || currentDlb.status !== "active") return null;
        if (!currentDlb.flipConditions.some((fc) => fc.id === event.flipConditionId)) return null;
        const rawEv = event.triggerEvidence.trim();
        const safeEv = rawEv.length <= 1000 ? rawEv : `${rawEv.slice(0, 997)}...`;
        if (!safeEv) return null;
        const newEpoch = activeKernelRef.bumpAuthorityEpoch(true);
        vault?.invalidateOnEpochBump(currentDlb.spaceId, newEpoch);
        abortCollaborationsForTarget(activeCollaborationAborts, { spaceId: currentDlb.spaceId }, "AuthorityFlipped");
        abortS2RunsForTarget(activeS2RunAborts, { spaceId: currentDlb.spaceId }, "AuthorityFlipped");
        void waveC2?.teardownSpace(currentDlb.spaceId);
        nodeHub?.fenceSpaceLeases(currentDlb.spaceId, newEpoch, "AuthorityFlipped");
        pausePlansOnAuthorityFlip({ kernel: activeKernelRef, store: activeStoreRef, planStore, dataDir }, currentDlb.spaceId, newEpoch);
        revokeTrustCellsOnFlip({ store: activeStoreRef, trustCellStore }, currentDlb.spaceId, newEpoch, "Authority flipped via deliberation");
        const flipped = activeStoreRef.flipDeliberation(
          event.deliberationId,
          { flipConditionId: event.flipConditionId, triggerEvidence: safeEv, flipLinkedMandate: true },
          newEpoch,
        );
        if (!flipped) return null;
        const sp = activeStoreRef.getSpace(flipped.deliberation.spaceId);
        if (sp) activeDelibSearchRef.indexDeliberation(flipped.deliberation, sp.compartmentId);
        return newEpoch;
      },
    });

    const folderSnapshotProvider = createReadOnlyFolderSnapshotProvider({
      secretsDir: kekManager.secretsDir,
      preimageDir: path.join(dataDir, "preimages"),
      kernelDir: dataDir,
    });

    vault = new CredentialVault({
      secretsDir: kekManager.secretsDir,
      nowMs,
      onChange: syncRedactor,
    });
    syncRedactor();

    const baseSpendStore = store.createSpendStore(() => activeKernelRef.getAuthorityEpoch());
    const spendPersistence = {
      ...baseSpendStore,
      recordSpend: (record: Parameters<NonNullable<typeof baseSpendStore.recordSpend>>[0]) => {
        activeStoreRef.recordSpend(record, activeKernelRef.getAuthorityEpoch(), {
          enforceBudget: false,
          suppressEvent: Boolean(record.taskId?.startsWith("isolated_run:")),
        });
      },
    };
    const modelPort: ModelPort =
      config.modelPort ??
      createModelPort({
        models: config.models,
        budget: store.getSpendBudget(),
        spendStore: spendPersistence,
        nowMs,
      });

    const localToken = config.authenticator
      ? null
      : loadOrCreateLocalToken(kekManager.secretsDir, config.authToken);
    const baseAuthenticator = createAuthVerifier({
      expectedToken: localToken,
      customAuthenticator: config.authenticator,
    });
    const authenticator = createSessionAwareAuthenticator(baseAuthenticator, sessionManager);

    // Startup-bound preference sample recorder (F-01.09): derives verified human caller strictly from bound authenticator.
    const preferenceRecorder = createPreferenceRecorder<DaemonAuthRequest>({
      authenticator: async (creds) => {
        const auth = await authenticator(creds);
        return {
          ok: auth.ok === true,
          actorId: deriveActorId(auth),
          principal: auth.principal ?? "unknown",
          isHuman: auth.isHuman === true,
          allowedSpaceIds: auth.spaceId ? [auth.spaceId] : null,
        };
      },
      memoryStore,
      nowMs,
    });

    // silan-ime M5 Pairing + Tier-B Inbox, SSRF-Safe WebClipper & Pluggable AudioMemoPort
    imePairing = new ImePairingService({
      dbPath: path.join(dataDir, "ime.sqlite"),
      kernel,
      nowMs,
      accessTokenTtlMs: config.imeAccessTokenTtlMs,
      rollingRenewalTtlMs: config.imeRollingRenewalTtlMs,
    });
    clipperPort = new WebClipperPort({
      dbPath: path.join(dataDir, "clipper.sqlite"),
      dnsLookup: config.clipperDnsLookup,
      transport: config.clipperTransport,
      nowMs,
    });
    const audioPort = new AudioMemoPort({
      provider: config.asrProvider ?? null,
      nowMs,
    });
    const activeKekRef = kekManager;
    const activeVaultRef = vault;
    const activeMemRef = memoryStore;
    const activeClipperRef = clipperPort;
    let boundPort = requestedPort;
    const connectorOAuth = new ConnectorOAuthManager({
      vault,
      getDaemonHost: () => host,
      getDaemonPort: () => boundPort,
      dnsLookup: config.netDnsLookup,
      onVaultChange: syncRedactor,
      nowMs,
    });
    const teardownSpaceAll = (sid: string) => {
      abortS2RunsForTarget(activeS2RunAborts, { spaceId: sid }, "SpaceTeardownOrForget");
      connectorOAuth.abortForSpace(sid);
      for (const [k, entry] of activeConnectorAborts.entries()) {
        if (entry.spaceId === sid) {
          entry.controller.abort(new Error("SpaceTornDown"));
          activeConnectorAborts.delete(k);
        }
      }
      nodeHub?.fenceSpaceLeases(sid, activeKernelRef.getAuthorityEpoch(), "SpaceTeardownOrForget");
      void waveC2?.teardownSpace(sid);
    };
    const runShredForCompartment = (cmpId: string) =>
      executeCompartmentShred({
        kernel: activeKernelRef,
        kekManager: activeKekRef,
        vault: activeVaultRef,
        store: activeStoreRef,
        memoryStore: activeMemRef,
        cognitiveRuntime,
        sharedSpaces: sharedSpacesRef,
        imeInbox: imeInbox ?? undefined,
        clipperPort: activeClipperRef,
        purgeCountersRef,
        compartmentId: cmpId,
        activeIsolatedRunAborts, activeCollaborationAborts, activeS2RunAborts, onTeardownSpace: teardownSpaceAll,
      });
    imeInbox = new ImeEventInbox({
      db: imePairing.getDatabase(),
      pairingService: imePairing,
      scanner,
      nowMs,
      onShredCompartmentHandlesImePurge: true,
      onShredCompartment: (cmpId) => { runShredForCompartment(cmpId); },
    });

    let routerDepsRef: DaemonRouterDeps | null = null;
    const waveC1 = createWaveC1Runtime({
      dataDir, kernel, store, modelPort, redactor, scanner, nowMs, extraExecutors: config.extraExecutors,
      executorIsolationLauncher: config.executorIsolationLauncher, requireHardCliIsolation: config.requireHardCliIsolation,
      daemonHost: host, getDaemonPort: () => boundPort, antigravityCommand: config.antigravityCommand,
      antigravityArgs: config.antigravityArgs, antigravityAuthProfileDir: config.antigravityAuthProfileDir,
      ...createDaemonS2Factories(() => routerDepsRef),
    });
    sharedSpacesRef = createSharedSpaceStoreWithBootRecovery({ kernel, store, memoryStore, envelopeStore: waveC1.envelopeStore, nowMs });
    const deferredPendingShreds = recoverPendingShredsOnStartup({ kernel, kekManager, store, activeIsolatedRunAborts, nowMs }, runShredForCompartment);
    sweepShreddedSharedRecordsOnStartup({ kernel, store, memoryStore, sharedSpaces: sharedSpacesRef });
    const startupReport: DaemonStartupReport = {
      phases, chainValid: chainResult.valid, chainCount: chainResult.count, unlockedKekIds, reconciledEffects,
      ...(waveC1.reconciledCollaborations.length > 0 ? { reconciledCollaborations: waveC1.reconciledCollaborations } : {}),
      ...(deferredPendingShreds.length > 0 ? { deferredPendingShreds } : {}),
    };

    // Record reconciled effects and daemon startup in monotonic event log
    const currentEpoch = kernel.getAuthorityEpoch();
    for (const rec of reconciledEffects) {
      store.emitEvent({
        type: "effect.reconciled",
        entityId: rec.effectId,
        authorityEpoch: currentEpoch,
        payload: { state: rec.state, outcomeDetail: rec.outcomeDetail },
      });
    }
    store.emitEvent({
      type: "daemon.started",
      authorityEpoch: currentEpoch,
      payload: {
        chainCount: chainResult.count,
        unlockedKekCount: unlockedKekIds.length,
        reconciledCount: reconciledEffects.length,
      },
    });

    wsHub = new WsHub({ store, authenticator, getRedactorForAuth, sessionManager, bindHost: host, ...originConfig });
    store.setEventListener((ev) => wsHub?.broadcast(ev));

    waveC2 = createWaveC2Runtime({
      kernel, store, vault, envelopeStore: waveC1.envelopeStore, redactor, scanner,
      getDaemonHost: () => host, getDaemonPort: () => boundPort,
      dnsLookup: config.netDnsLookup, browserExecutablePath: config.browserExecutablePath, syncRedactor, nowMs,
    });
    nodeHub = new PrimaryNodeHub({
      secretsDir: kekManager.secretsDir,
      kernel,
      store,
      envelopeStore: waveC1.envelopeStore,
      getDaemonHost: () => host,
      getDaemonPort: () => boundPort,
      dnsLookup: config.netDnsLookup,
      nowMs,
    });
    const activeNodeHub = nodeHub;
    const waveE3 = initializeSharedSpaceRuntime({
      kernel, store, memoryStore, envelopeStore: waveC1.envelopeStore, existingSharedSpaces: sharedSpacesRef, selfIdentity: activeNodeHub.primaryIdentity,
      getDaemonHost: () => host, getDaemonPort: () => boundPort, dnsLookup: config.netDnsLookup, onWholeSpaceShred: runShredForCompartment, nowMs,
    });
    sharedSpaceHubClose = () => waveE3.sharedSpaceHub.close();
    const activeWaveC2 = waveC2;
    const routerDeps: DaemonRouterDeps = {
      dataDir,
      daemonHost: host,
      getDaemonPort: () => boundPort,
      prestateBudgetBytes: config.kernelConfig?.prestateBudgetBytes ?? 1024 * 1024,
      kernel,
      kekManager,
      vault,
      getRedactorForAuth,
      getRedactorForSpace,
      getLeakFirewallForAuth,
      getLeakFirewallForSpace,
      getScannerForSpace,
      redactor,
      scanner,
      leakFirewall,
      store,
      memoryStore,
      noteStore,
      commitmentStore,
      marginNoteStore,
      deliberationSearchStore, planStore, playbookStore, trustCellStore,
      pendingTrustEffectMeta, preferenceRecorder, synthesisStore, tensionStore, cognitiveRuntime,
      imePairing, imeInbox, clipperPort, audioPort, folderSnapshotProvider, modelPort,
      envelopeStore: waveC1.envelopeStore, executorRegistry: waveC1.executorRegistry,
      executorIsolationLauncher: waveC1.executorIsolationLauncher,
      disableExternalHarnesses: Boolean(config.disableExternalHarnesses),
      browserPort: activeWaveC2.browserPort, mcpManager: activeWaveC2.mcpManager,
      connectorOAuth, activeConnectorAborts, nodeHub: activeNodeHub,
      sharedSpaces: waveE3.sharedSpaces, sharedSpaceHub: waveE3.sharedSpaceHub,
      netDnsLookup: config.netDnsLookup, teardownSpaceExternalPorts: teardownSpaceAll,
      hasInjectedModels: Boolean(config.models || config.modelPort),
      initialDefaultModel: config.defaultModel,
      defaultModel: config.defaultModel,
      getRuntimeModelSettings: () =>
        readEffectiveRuntimeModelSettings(activeStoreRef.getDatabase(), modelPort, {
          daemonHost: host,
          daemonPort: boundPort,
        }),
      purgeCountersRef,
      activeIsolatedRunAborts,
      activeCollaborationLocks,
      activeCollaborationAborts,
      activeS2RunAborts,
      authenticator,
      baseAuthenticator,
      sessionManager,
      allowedOrigins: originConfig.allowedOrigins,
      webDistDir: config.webDistDir,
      startupReport,
      syncRedactor,
      nowMs,
    };
    routerDepsRef = routerDeps;
    const recoveredS2Batches = await recoverIncompleteS2BatchesOnStartup(routerDeps);
    if (recoveredS2Batches.length > 0) startupReport.recoveredS2Batches = recoveredS2Batches;
    const app = createDaemonRouter(routerDeps);

    // Phase 5: Bind HTTP + WS transport ONLY after all Ring-0 & KEK checks succeed
    recordPhase("bind_transport");
    server = http.createServer(
      createNodeHonoHandler({
        app,
        bindHost: host,
        maxBodyBytes: config.maxBodyBytes,
        ...originConfig,
      }),
    );
    attachDaemonWsUpgrade(server, wsHub, activeNodeHub, waveE3.sharedSpaceHub);

    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => reject(err);
      server!.once("error", onError);
      server!.listen(requestedPort, host, () => {
        server!.off("error", onError);
        try {
          boundPort = (server!.address() as AddressInfo).port;
          const hydratedModel = hydrateRuntimeModelSettings(activeStoreRef.getDatabase(), modelPort, config.defaultModel, {
            daemonHost: host,
            daemonPort: boundPort,
          });
          routerDeps.defaultModel = hydratedModel.activeDefaultModel;
          if (hydratedModel.skippedGateways.length > 0) {
            startupReport.skippedGateways = hydratedModel.skippedGateways;
          }
          activeNodeHub.rehydrateRelaySubscriptions();
          waveE3.rehydrateRelays();
          resolve();
        } catch (err) {
          reject(err);
        }
      });
    });

    const urlHost = host.includes(":") ? `[${host}]` : host;
    const url = `http://${urlHost}:${boundPort}`;
    const wsUrl = `ws://${urlHost}:${boundPort}/ws`;

    let closed = false;
    const activeWs = wsHub;
    const activeServer = server;

    return {
      host,
      port: boundPort,
      url,
      wsUrl,
      authToken: localToken,
      startupReport,
      kernel,
      kekManager,
      vault,
      redactor,
      scanner,
      leakFirewall,
      store,
      memoryStore,
      noteStore,
      commitmentStore,
      marginNoteStore,
      deliberationSearchStore,
      planStore, playbookStore, trustCellStore, preferenceRecorder, synthesisStore, tensionStore, cognitiveRuntime,
      imePairing, imeInbox, clipperPort, audioPort, modelPort,
      envelopeStore: waveC1.envelopeStore, executorRegistry: waveC1.executorRegistry,
      browserPort: activeWaveC2.browserPort, mcpManager: activeWaveC2.mcpManager,
      nodeHub: activeNodeHub, sharedSpaces: waveE3.sharedSpaces, sharedSpaceHub: waveE3.sharedSpaceHub,
      createModelSpendStore() {
        return activeStoreRef.createSpendStore(() => activeKernelRef.getAuthorityEpoch());
      },
      async close(): Promise<void> {
        if (closed) return;
        closed = true;
        for (const ctrl of activeIsolatedRunAborts.values()) ctrl.abort(new Error("DaemonShuttingDown"));
        activeIsolatedRunAborts.clear();
        for (const entry of activeCollaborationAborts.values()) entry.controller.abort(new Error("DaemonShuttingDown"));
        activeCollaborationAborts.clear();
        for (const entry of activeS2RunAborts.values()) entry.controller.abort(new Error("DaemonShuttingDown"));
        activeS2RunAborts.clear();
        for (const entry of activeConnectorAborts.values()) entry.controller.abort(new Error("DaemonShuttingDown"));
        activeConnectorAborts.clear();
        waveE3.sharedSpaceHub.close();
        await activeNodeHub.closeAll();
        await activeWaveC2.closeAll();
        await activeWs.closeAll();
        await new Promise<void>((resolve) => {
          activeServer.closeAllConnections?.();
          activeServer.close(() => resolve());
        });
        closeAllStores();
      },
    };
  } catch (err) {
    await cleanupOnAbort();
    throw err;
  }
}
