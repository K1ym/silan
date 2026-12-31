import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { CognitiveRuntime, createPreferenceRecorder } from "../../../packages/cognition/src/index.ts";
import { S2AuthorizationModeSchema } from "../../../packages/contracts/src/index.ts";
import { Microkernel } from "../../../packages/kernel/src/index.ts";
import { AudioMemoPort, createConfiguredAsrProvider } from "../../../packages/ports/src/audio/index.ts";
import { applyPendingUpgradeRollbackIfPresent } from "../../../packages/ports/src/backup/index.ts";
import { WebClipperPort } from "../../../packages/ports/src/clipper/index.ts";
import { ImeEventInbox, ImePairingService } from "../../../packages/ports/src/ime/index.ts";
import { ConnectorOAuthManager } from "../../../packages/ports/src/index.ts";
import { createModelPort, type ModelPort } from "../../../packages/ports/src/model/index.ts";
import { CredentialVault, KekManager, PreSendSecretScanner } from "../../../packages/secrets/src/index.ts";
import { createAuthVerifier, createLocalTokenController, createSessionAwareAuthenticator, isLoopbackHost } from "./security/auth.ts";
import {
  attachDaemonWsUpgrade,
  attachFederationServiceForShred,
  attachProactiveTriggerServiceForShred,
  createInitialPurgeCounters,
  createRedactorManager,
  createSharedSpaceStoreWithBootRecovery,
  initializeBackgroundCognitionServices,
  initializeCognitionStores,
  initializeContinuityAndOutboxStores,
  initializePaymentApprovalStore,
  initializeSharedSpaceRuntime,
  registerDaemonPorts,
  sweepShreddedSharedRecordsOnStartup,
  type DaemonBackgroundCognitionServices,
  type DaemonCognitionStores,
  type DaemonContinuityAndOutboxStores,
} from "./bootstrap-stores.ts";
import type { SharedSpaceStore } from "./stores/shared-spaces.ts";
import { abortCollaborationsForTarget, createWaveC1Runtime } from "./runtime/collaboration-bootstrap.ts";
import { initializeAndRecoverAsyncSubtaskQueue, shutdownAsyncSubtaskQueue } from "./runtime/collaboration-queue.ts";
import {
  drainDetachedDaemonRuns,
  flushDueOutboxBatchesAndBroadcast,
  reconcileOrphanedS2AttemptsOnStartup,
} from "./runtime/detached-runs.ts";
import {
  ExecutionPolicyController,
  resolveStartupExecutionPolicy,
} from "./services/execution-policy.ts";
import { createS2AssetRegistry, type S2AssetRegistry } from "./s2/asset-loader.ts";
import { abortAllActiveDaemonRuns, createS2AssetAuditLogger } from "./s2/space-instructions.ts";
import { abortS2RunsForTarget, createDaemonS2Factories, recoverIncompleteS2BatchesOnStartup } from "./s2/tool-backend.ts";
import { createReadOnlyFolderSnapshotProvider } from "./services/folder-snapshot.ts";
import { FederationService } from "./services/federation-service.ts";
import {
  BackgroundModelHealthTracker,
  selectDynamicBackgroundModel,
} from "./services/dynamic-background-model.ts";
import { IdleCognitionScheduler } from "./services/idle-cognition-scheduler.ts";
import { ProactiveTriggerService } from "./services/proactive-trigger-service.ts";
import { createNodeHonoHandler, normalizeOriginConfig } from "./http-bridge.ts";
import type { DaemonLockHandle } from "./lock.ts";
import { acquireDaemonLock } from "./lock.ts";
import { recoverPendingShredsOnStartup } from "./runtime/isolated-cascade.ts";
import { PrimaryNodeHub, rehydrateExecutionNodePorts } from "./connectors/node-hub.ts";
import { deriveActorId, executeCompartmentShred } from "./routes/helpers.ts";
import { createDaemonRouter, DAEMON_VERSION } from "./routes/index.ts";
import { CloudConnectService } from "./services/cloud-connect.ts";
import { pausePlansOnAuthorityFlip } from "./services/plans.ts";
import { attachNodeHubForShred, attachPreferenceRecorderForShred } from "./services/shred-participants.ts";
import { revokeTrustCellsOnFlip } from "./services/trust-cells.ts";
import { revokeSpaceWorkspaceGrantsOnFlip } from "./services/workspace-grants.ts";
import { executePostSendSecretScrub } from "./security/secret-scrub.ts";
import { purgeTombstonedSharedRecordProjections } from "./services/shared-space-ingest.ts";
import { BrowserSessionManager } from "./security/session-auth.ts";
import {
  hydrateRuntimeModelSettings,
  readEffectiveRuntimeModelSettings,
  reconcileAuthorizationModeTransition,
} from "./stores/settings.ts";
import { DaemonStore } from "./stores/daemon-store.ts";
import type { ActiveCollaborationAbort, ActiveS2RunAbort, DaemonAuthContext, DaemonAuthRequest, DaemonConfig, DaemonHandle, DaemonRouterDeps, DaemonStartupReport, PendingTrustEffectMeta, StartupPhase } from "./types.ts";
import { DAEMON_PORT_ID, SYSTEM_AUDIT_COMPARTMENT } from "./types.ts";
import { createWaveC2Runtime, type WaveC2Runtime } from "./connectors/bootstrap.ts";
import { WsHub } from "./runtime/ws-hub.ts";

export * from "./security/auth.ts";
export * from "./http-bridge.ts";
export * from "./security/session-auth.ts";
export * from "./stores/daemon-store.ts";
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
  let continuityStores: DaemonContinuityAndOutboxStores | null = null;
  let bgCognition: DaemonBackgroundCognitionServices | null = null;
  let imePairing: ImePairingService | null = null;
  let imeInbox: ImeEventInbox | null = null;
  let clipperPort: WebClipperPort | null = null;
  let wsHub: WsHub | null = null;
  let waveC2: WaveC2Runtime | null = null;
  let nodeHub: PrimaryNodeHub | null = null;
  let sharedSpaceHubClose: (() => void) | null = null;
  let executionPolicyController: ExecutionPolicyController | null = null;
  let idleCognitionScheduler: IdleCognitionScheduler | null = null;
  let proactiveTriggerService: ProactiveTriggerService | null = null;
  let federationService: FederationService | null = null;
  let cloudConnectService: CloudConnectService | null = null;
  let bgModelHealthTracker: BackgroundModelHealthTracker | null = null;
  let kekRenewalTimer: ReturnType<typeof setInterval> | null = null;
  let unsubscribeSessionLockSignal: (() => void) | null = null;
  let detachPreferenceRecorderShred: (() => void) | null = null;
  let detachNodeHubShred: (() => void) | null = null;
  let detachPaymentApprovalStore: (() => void) | null = null;
  let detachProactiveTriggerShred: (() => void) | null = null;
  let detachFederationShred: (() => void) | null = null;
  let closed = false;
  const daemonShutdownAbort = new AbortController();
  let closePromise: Promise<void> | null = null;
  let s2AssetRegistry: S2AssetRegistry | null = null;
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

  const stopBackgroundTimers = () => {
    if (kekRenewalTimer) {
      clearInterval(kekRenewalTimer);
      kekRenewalTimer = null;
    }
    idleCognitionScheduler?.stop();
    proactiveTriggerService?.stop();
    unsubscribeSessionLockSignal?.();
    unsubscribeSessionLockSignal = null;
    executionPolicyController?.stop();
  };

  const closeAllStores = () => {
    closed = true;
    if (!daemonShutdownAbort.signal.aborted) daemonShutdownAbort.abort();
    stopBackgroundTimers();
    idleCognitionScheduler = null;
    proactiveTriggerService = null;
    federationService = null;
    detachPreferenceRecorderShred?.();
    detachPreferenceRecorderShred = null;
    detachNodeHubShred?.();
    detachNodeHubShred = null;
    detachPaymentApprovalStore?.();
    detachPaymentApprovalStore = null;
    detachProactiveTriggerShred?.();
    detachProactiveTriggerShred = null;
    detachFederationShred?.();
    detachFederationShred = null;
    bgModelHealthTracker?.close();
    bgModelHealthTracker = null;
    bgCognition?.close();
    bgCognition = null;
    s2AssetRegistry?.close();
    redactorMgr.clearAll();
    leakFirewall.clearKnownSecrets();
    pendingTrustEffectMeta.clear();
    sessionManager.clear();
    clipperPort?.close();
    imeInbox?.close();
    imePairing?.close();
    cogStores?.close();
    continuityStores?.detach();
    kekManager?.close();
    vault?.close();
    store?.close();
    kernel?.close();
    daemonLock.release();
  };

  const cleanupOnAbort = async () => {
    closed = true;
    if (!daemonShutdownAbort.signal.aborted) daemonShutdownAbort.abort();
    stopBackgroundTimers();
    bgCognition?.backgroundCognitionBudgetStore.abortAllForForegroundActivity("daemon_shutdown");
    abortAllActiveDaemonRuns({ activeIsolatedRunAborts, activeCollaborationAborts, activeS2RunAborts, activeConnectorAborts });
    sharedSpaceHubClose?.();
    if (nodeHub) await nodeHub.closeAll().catch(() => {});
    if (cloudConnectService) await cloudConnectService.close().catch(() => {});
    if (waveC2) await waveC2.closeAll().catch(() => {});
    if (wsHub) await wsHub.closeAll().catch(() => {});
    if (server && server.listening) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    closeAllStores();
  };

  try {
    // DEF-01: Apply any staged offline pre-upgrade rollback BEFORE opening any SQLite handles.
    const appliedRollback = await applyPendingUpgradeRollbackIfPresent(dataDir);

    // Phase 1: Open Ring-0 Microkernel (schema v2)
    recordPhase("open_kernel");
    kernel = new Microkernel({
      ...config.kernelConfig,
      resourceLimits: {
        ...config.kernelConfig?.resourceLimits,
        money: config.kernelConfig?.resourceLimits?.money ?? 1_000_000_000,
        disclosure: Math.max(4096, config.kernelConfig?.resourceLimits?.disclosure ?? 4096),
      },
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

    // Initialize DaemonStore, resolve execution policy (CLI/env > persisted > default), Ring-1.5 stores & Auth
    store = new DaemonStore({
      dataDir,
      nowMs,
      initialBudget: config.spendBudget,
      enableDetachedRuns: false,
    });
    const resolvedStartupPolicy = resolveStartupExecutionPolicy({
      configAuthorizationMode: config.authorizationMode,
      configEnableDetachedRuns: config.enableDetachedRuns,
      persisted: store.readExecutionPolicySettings(),
    });
    const enableDetachedRuns = resolvedStartupPolicy.policy.enableDetachedRuns;
    const authorizationMode = S2AuthorizationModeSchema.parse(resolvedStartupPolicy.policy.authorizationMode);
    if (enableDetachedRuns) {
      store.setEnableDetachedRuns(true);
    }
    continuityStores = initializeContinuityAndOutboxStores({
      store,
      nowMs,
      enableDetachedRuns,
    });
    const { outboxDeliveryStore, brainExecutorSessions, activeWorkStore } = continuityStores;
    const paymentApprovalInit = initializePaymentApprovalStore({ store, nowMs });
    detachPaymentApprovalStore = paymentApprovalInit.detach;
    const { paymentApprovalStore } = paymentApprovalInit;
    rehydrateExecutionNodePorts(kernel, store);

    let sharedSpacesRef: SharedSpaceStore | undefined;
    const purgeCountersRef = createInitialPurgeCounters();
    cogStores = initializeCognitionStores({
      dataDir,
      store,
      nowMs,
      purgeCountersRef,
      enableWorkspaceGrants: authorizationMode === "explicit_default_b",
      onExtraPurgeInTx: (cmpId) => sharedSpacesRef?.purgeCognitionInTx(cmpId, store?.getSpaceByCompartment(cmpId)?.id),
    });
    const {
      memoryStore,
      cognitionQueries,
      synthesisStore,
      tensionStore,
      noteStore,
      commitmentStore,
      marginNoteStore,
      deliberationSearchStore, planStore, playbookStore, seamsStore, trustCellStore, workspaceGrantStore,
    } = cogStores;
    const authorizationModeTransition = reconcileAuthorizationModeTransition({
      settingsStore: store,
      workspaceGrantStore,
      currentMode: authorizationMode,
      nowMs: nowMs(),
    });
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
        revokeSpaceWorkspaceGrantsOnFlip({ store: activeStoreRef, trustCellStore, workspaceGrantStore }, currentDlb.spaceId, newEpoch, "Authority flipped via deliberation");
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
    store.setPricingStatusResolver((provider, modelId) => modelPort.resolveModelProfile(provider, modelId).pricing.status);

    const localTokenController = createLocalTokenController({
      secretsDir: kekManager.secretsDir,
      explicitToken: config.authToken,
      hasCustomAuthenticator: Boolean(config.authenticator),
      nowMs,
    });
    const baseAuthenticator = createAuthVerifier({
      tokenProvider: () => localTokenController.getCurrentToken(),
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
      synthesisStore,
      nowMs,
    });
    detachPreferenceRecorderShred = attachPreferenceRecorderForShred(store, preferenceRecorder);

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
      provider:
        config.asrProvider !== undefined
          ? config.asrProvider
          : (createConfiguredAsrProvider({ vault, env: process.env }) ?? null),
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
      nodeHub?.purgeStandbyInboxForSpace(sid);
      void waveC2?.teardownSpace(sid);
    };
    const runShredForCompartment = (cmpId: string, opts?: { teardownSpace?: boolean }) =>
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
        activeIsolatedRunAborts, activeCollaborationAborts, activeS2RunAborts,
        onTeardownSpace: opts?.teardownSpace === false ? undefined : teardownSpaceAll,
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
    bgModelHealthTracker = new BackgroundModelHealthTracker({ modelPort, nowMs });
    const activeBgHealthTracker = bgModelHealthTracker;
    const hasInjectedModelsFlag = Boolean(config.models || config.modelPort);
    bgCognition = initializeBackgroundCognitionServices({
      dataDir,
      daemonHost: host,
      getDaemonPort: () => boundPort,
      store,
      memoryStore,
      executorRegistry: waveC1.executorRegistry,
      modelPort,
      leakFirewall,
      redactor,
      globalRedactor: getRedactorForAuth({ ok: true, isHuman: true, spaceId: null }),
      scanner,
      defaultModel: config.defaultModel,
      resolveDirectModel: async (req) => {
        const settings = routerDepsRef
          ? routerDepsRef.getRuntimeModelSettings()
          : readEffectiveRuntimeModelSettings(activeStoreRef.getDatabase(), modelPort, {
              daemonHost: host,
              daemonPort: boundPort,
            });
        return await selectDynamicBackgroundModel({
          spaceId: req.spaceId,
          purpose: req.purpose,
          explicitProvider: req.provider,
          explicitModelId: req.modelId,
          preferredProvider: req.preferredProvider,
          preferredModelId: req.preferredModelId,
          estimatedInputChars: req.estimatedInputChars,
          excludeModels: req.excludeModels,
          settings,
          defaultModel: routerDepsRef?.defaultModel ?? config.defaultModel,
          modelPort,
          vault: activeVaultRef,
          store: activeStoreRef,
          hasInjectedModels: hasInjectedModelsFlag,
          healthTracker: activeBgHealthTracker,
          nowMs: nowMs(),
        });
      },
      nowMs,
    });
    const { backgroundCognitionBudgetStore, backgroundCognitionPort } = bgCognition;
    idleCognitionScheduler = new IdleCognitionScheduler(
      {
        kernel,
        store,
        memoryStore,
        cognitionQueries,
        noteStore,
        commitmentStore,
        marginNoteStore,
        folderSnapshotProvider,
        backgroundCognitionBudgetStore,
        backgroundCognitionPort,
        scanner,
        getScannerForSpace,
        dataDir,
        secretsDir: kekManager.secretsDir,
        getActiveForegroundRunCount: () =>
          activeS2RunAborts.size + activeIsolatedRunAborts.size + activeCollaborationAborts.size,
        nowMs,
      },
      config.idleCognition,
    );
    const activeIdleScheduler = idleCognitionScheduler;
    proactiveTriggerService = new ProactiveTriggerService({
      db: store.getDatabase(),
      dataDir,
      kernel,
      store,
      envelopeStore: waveC1.envelopeStore,
      memoryStore,
      noteStore,
      commitmentStore,
      marginNoteStore,
      backgroundCognitionBudgetStore,
      leakFirewall,
      getLeakFirewallForAuth,
      getLeakFirewallForSpace,
      getRedactorForSpace,
      scanner,
      getScannerForSpace,
      getActiveForegroundRunCount: () =>
        activeS2RunAborts.size + activeIsolatedRunAborts.size + activeCollaborationAborts.size,
      nowMs,
    });
    const activeProactiveTriggerService = proactiveTriggerService;
    detachProactiveTriggerShred = attachProactiveTriggerServiceForShred(store, activeProactiveTriggerService);
    federationService = new FederationService(
      {
        store, dataDir, secretsDir: kekManager.secretsDir, kernel, memoryStore, noteStore,
        leakFirewall, getLeakFirewallForAuth, getLeakFirewallForSpace, scanner, getScannerForSpace,
        daemonHost: host, getDaemonPort: () => boundPort, netDnsLookup: config.netDnsLookup, nowMs,
      },
      config.federation,
    );
    const activeFederationService = federationService;
    detachFederationShred = attachFederationServiceForShred(store, activeFederationService);
    sharedSpacesRef = createSharedSpaceStoreWithBootRecovery({ kernel, store, memoryStore, envelopeStore: waveC1.envelopeStore, nowMs });
    const deferredPendingShreds = recoverPendingShredsOnStartup({ kernel, kekManager, store, activeIsolatedRunAborts, nowMs }, runShredForCompartment);
    sweepShreddedSharedRecordsOnStartup({ kernel, store, memoryStore, sharedSpaces: sharedSpacesRef });
    const startupReport: DaemonStartupReport = {
      phases, chainValid: chainResult.valid, chainCount: chainResult.count, unlockedKekIds, reconciledEffects,
      ...(appliedRollback.applied && appliedRollback.snapshotId && appliedRollback.result
        ? { appliedUpgradeRollback: { snapshotId: appliedRollback.snapshotId, restoredEntries: appliedRollback.result.restoredEntries } }
        : {}),
      authorizationModeTransition,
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
    const activeWsHub = wsHub;
    wsHub.attachOutboxStore(outboxDeliveryStore);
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
    detachNodeHubShred = attachNodeHubForShred(store, activeNodeHub);
    const waveE3 = initializeSharedSpaceRuntime({
      kernel, store, memoryStore, envelopeStore: waveC1.envelopeStore, existingSharedSpaces: sharedSpacesRef, selfIdentity: activeNodeHub.primaryIdentity,
      getDaemonHost: () => host, getDaemonPort: () => boundPort, dnsLookup: config.netDnsLookup, onWholeSpaceShred: runShredForCompartment, nowMs,
    });
    sharedSpaceHubClose = () => waveE3.sharedSpaceHub.close();
    const activeWaveC2 = waveC2;
    s2AssetRegistry = createS2AssetRegistry({
      dataDir, defaultAssetsDir: config.s2DefaultAssetsDir, scanner, redactor,
      watch: config.watchS2Assets, nowMs, onAuditReload: createS2AssetAuditLogger(activeKernelRef, nowMs),
    });
    const activeS2Assets = s2AssetRegistry;
    cloudConnectService = new CloudConnectService({
      dataDir,
      secretsDir: path.join(dataDir, "secrets"),
      getLocalOrigin: () => ({ host, port: boundPort }),
      serverVersion: DAEMON_VERSION,
      ...config.cloudConnect,
      nowMs,
    });
    const activeCloudConnect = cloudConnectService;
    const closeDaemon = (opts?: { gracefulHttp?: boolean }): Promise<void> => {
      if (closePromise) {
        if (!opts?.gracefulHttp) server?.closeAllConnections?.();
        return closePromise;
      }
      closed = true;
      if (!daemonShutdownAbort.signal.aborted) daemonShutdownAbort.abort();
      closePromise = (async () => {
        stopBackgroundTimers();
        shutdownAsyncSubtaskQueue({ activeCollaborationAborts });
        backgroundCognitionBudgetStore.abortAllForForegroundActivity("daemon_shutdown");
        for (const entry of activeS2RunAborts.values()) {
          if (entry.abortReason === undefined) entry.abortReason = "shutdown";
        }
        abortAllActiveDaemonRuns({ activeIsolatedRunAborts, activeCollaborationAborts, activeS2RunAborts, activeConnectorAborts });
        await drainDetachedDaemonRuns(activeS2RunAborts, 3_000);
        waveE3.sharedSpaceHub.close();
        await activeCloudConnect.close();
        await activeNodeHub.closeAll();
        await activeWaveC2.closeAll();
        if (wsHub) await wsHub.closeAll();
        if (server && server.listening) {
          const activeSrv = server;
          await new Promise<void>((resolve) => {
            if (opts?.gracefulHttp) {
              activeSrv.closeIdleConnections?.();
              const forceTimer = setTimeout(() => activeSrv.closeAllConnections?.(), 100);
              forceTimer.unref?.();
              activeSrv.close(() => {
                clearTimeout(forceTimer);
                resolve();
              });
            } else {
              activeSrv.closeAllConnections?.();
              activeSrv.close(() => resolve());
            }
          });
        }
        closeAllStores();
      })();
      return closePromise;
    };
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
      cognitionQueries,
      noteStore,
      commitmentStore,
      marginNoteStore,
      deliberationSearchStore, planStore, playbookStore, seamsStore, trustCellStore, workspaceGrantStore,
      pendingTrustEffectMeta, preferenceRecorder, synthesisStore, tensionStore, cognitiveRuntime,
      backgroundCognitionBudgetStore, backgroundCognitionPort,
      idleCognitionScheduler: activeIdleScheduler,
      proactiveTriggerService: activeProactiveTriggerService,
      postTurnMemoryJudge: config.postTurnMemoryJudge,
      postTurnMemoryJudgeTimeoutMs: config.postTurnMemoryJudgeTimeoutMs,
      autoPostTurnDistill: config.autoPostTurnDistill,
      backgroundModelHealthTracker: activeBgHealthTracker,
      federationService: activeFederationService,
      imePairing, imeInbox, clipperPort, audioPort, folderSnapshotProvider, modelPort,
      envelopeStore: waveC1.envelopeStore, executorRegistry: waveC1.executorRegistry,
      executorIsolationLauncher: waveC1.executorIsolationLauncher,
      disableExternalHarnesses: Boolean(config.disableExternalHarnesses),
      browserPort: activeWaveC2.browserPort, mcpManager: activeWaveC2.mcpManager,
      connectorOAuth, activeConnectorAborts, nodeHub: activeNodeHub, paymentApprovalStore,
      sharedSpaces: waveE3.sharedSpaces, sharedSpaceHub: waveE3.sharedSpaceHub,
      netDnsLookup: config.netDnsLookup, teardownSpaceExternalPorts: teardownSpaceAll,
      shredCompartment: runShredForCompartment,
      purgeTombstonedSharedRecord: (recordId, opts) =>
        purgeTombstonedSharedRecordProjections({
          kernel: activeKernelRef,
          store: activeStoreRef,
          memoryStore: activeMemRef,
          sharedSpaces: waveE3.sharedSpaces,
          recordId,
          vacuumKernel: opts?.vacuumKernel,
        }),
      scrubPostSendSecret: (params) => executePostSendSecretScrub({ deps: routerDeps, ...params }),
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
      localTokenController,
      sessionManager,
      allowedOrigins: originConfig.allowedOrigins,
      getDynamicAllowedOrigins: () => activeCloudConnect.getDynamicAllowedOrigins(),
      cloudConnectService: activeCloudConnect,
      webDistDir: config.webDistDir,
      startupReport,
      wsHub: activeWsHub,
      requestControlledShutdown: () => {
        void closeDaemon({ gracefulHttp: true }).catch(() => {});
      },
      daemonShutdownSignal: daemonShutdownAbort.signal,
      s2AssetRegistry: activeS2Assets,
      authorizationMode,
      enableDetachedRuns,
      getExecutionPolicyHealth: () => executionPolicyController!.getHealthSummary(),
      getExecutionPolicyState: () => executionPolicyController!.getState(),
      updateExecutionPolicy: (input) => executionPolicyController!.updatePolicy(input),
      ...(config.subtaskHostMetricsProbe ? { subtaskHostMetricsProbe: config.subtaskHostMetricsProbe } : {}),
      outboxDeliveryStore,
      brainExecutorSessions,
      activeWorkStore,
      syncRedactor,
      nowMs,
    };
    routerDepsRef = routerDeps;
    executionPolicyController = new ExecutionPolicyController({
      getDeps: () => routerDeps,
      resolvedStartup: resolvedStartupPolicy,
    });
    const recoveredS2Batches = await recoverIncompleteS2BatchesOnStartup(routerDeps);
    if (recoveredS2Batches.length > 0) startupReport.recoveredS2Batches = recoveredS2Batches;
    const reconciledDetached = reconcileOrphanedS2AttemptsOnStartup(routerDeps);
    if (reconciledDetached.length > 0) {
      startupReport.reconciledDetachedAttempts = reconciledDetached.map((r) => ({
        attemptId: r.attemptId,
        runId: r.runId,
        spaceId: r.spaceId,
        stopReason: r.stopReason,
      }));
    }
    const app = createDaemonRouter(routerDeps);

    // Phase 5: Bind HTTP + WS transport ONLY after all Ring-0 & KEK checks succeed
    recordPhase("bind_transport");
    server = http.createServer(
      createNodeHonoHandler({
        app,
        bindHost: host,
        maxBodyBytes: config.maxBodyBytes,
        ...originConfig,
        getAllowedOrigins: () => activeCloudConnect.getDynamicAllowedOrigins(),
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
          executionPolicyController?.startInitialOutboxSchedulerIfEnabled();
          initializeAndRecoverAsyncSubtaskQueue(routerDeps);
          activeIdleScheduler.start();
          activeProactiveTriggerService.start();
          const kekRenewalIntervalMs = config.kekRenewalIntervalMs ?? 6 * 60 * 60_000;
          if (Number.isFinite(kekRenewalIntervalMs) && kekRenewalIntervalMs > 0) {
            kekRenewalTimer = setInterval(() => {
              if (closed || activeKekRef.isLocked() || activeKernelRef.isClockTrapped()) return;
              try {
                activeKekRef.renewUnlockedKeks({
                  sessionUnlocked: true,
                  screenLocked: false,
                  idleExpired: false,
                  kernel: activeKernelRef,
                  nowMs,
                  expectedLockEpoch: activeKekRef.getLockEpoch(),
                });
              } catch {
                // Fail closed on lock/clock-trap/close races
              }
            }, kekRenewalIntervalMs);
            kekRenewalTimer.unref?.();
          }
          if (config.onSessionLockSignal) {
            const unsub = config.onSessionLockSignal((signal) => {
              if (closed) return;
              activeKekRef.renewUnlockedKeks({
                sessionUnlocked: signal.sessionUnlocked === true,
                screenLocked: signal.screenLocked === true,
                idleExpired: signal.idleExpired === true,
                kernel: activeKernelRef,
                nowMs: signal.nowMs ?? nowMs,
              });
            });
            unsubscribeSessionLockSignal = typeof unsub === "function" ? unsub : null;
          }
          resolve();
        } catch (err) {
          reject(err);
        }
      });
    });

    const urlHost = host.includes(":") ? `[${host}]` : host;
    const url = `http://${urlHost}:${boundPort}`;
    const wsUrl = `ws://${urlHost}:${boundPort}/ws`;

    return {
      host,
      port: boundPort,
      url,
      wsUrl,
      get authToken() { return localTokenController.getCurrentToken(); },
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
      planStore, playbookStore, seamsStore, trustCellStore, workspaceGrantStore, preferenceRecorder, synthesisStore, tensionStore, cognitiveRuntime,
      imePairing, imeInbox, clipperPort, audioPort, modelPort,
      envelopeStore: waveC1.envelopeStore, executorRegistry: waveC1.executorRegistry,
      browserPort: activeWaveC2.browserPort, mcpManager: activeWaveC2.mcpManager,
      nodeHub: activeNodeHub, paymentApprovalStore, sharedSpaces: waveE3.sharedSpaces, sharedSpaceHub: waveE3.sharedSpaceHub,
      s2AssetRegistry: activeS2Assets,
      outboxDeliveryStore,
      brainExecutorSessions,
      activeWorkStore,
      backgroundCognitionBudgetStore,
      backgroundCognitionPort,
      idleCognitionScheduler: activeIdleScheduler,
      proactiveTriggerService: activeProactiveTriggerService,
      federationService: activeFederationService,
      cloudConnectService: activeCloudConnect,
      renewUnlockedKeks(params) {
        return activeKekRef.renewUnlockedKeks({
          ...params,
          kernel: activeKernelRef,
          nowMs: params.nowMs ?? nowMs,
        });
      },
      flushDueOutboxBatches(opts) {
        return flushDueOutboxBatchesAndBroadcast({
          deps: routerDeps,
          outbox: outboxDeliveryStore,
          flushOptions: opts,
        });
      },
      getExecutionPolicyState() {
        return executionPolicyController!.getState();
      },
      createModelSpendStore() {
        return activeStoreRef.createSpendStore(() => activeKernelRef.getAuthorityEpoch());
      },
      close(): Promise<void> {
        return closeDaemon();
      },
    };
  } catch (err) {
    await cleanupOnAbort();
    throw err;
  }
}
