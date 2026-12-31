import crypto from "node:crypto";
import type { Models } from "@earendil-works/pi-ai";
import type {
  CognitiveRuntime,
  CommitmentStore,
  DeliberationSearchStore,
  FolderSnapshotProvider,
  LivingSynthesisStore,
  MarginNoteStore,
  PlanStore,
  PlaybookV2Store,
  PostTurnMemoryJudge,
  PreferenceRecorder,
  S2MessageQueue,
  SeamsEvolutionStore,
  TensionCardStore,
  TrustCellStore,
  WorkspaceGrantStore,
} from "../../../packages/cognition/src/index.ts";
import type {
  BackgroundCognitionInferencePort,
  DaemonEvent,
  ExecutionPolicyStateResponse,
  OutboxDeliveryBatch,
  RuntimeModelSettings,
  S2AuthorizationMode,
  ScrubAccidentResult,
  Space,
  SpendBudgetConfig,
  TrustCellEnvelope,
  UpdateExecutionPolicyBody,
} from "../../../packages/contracts/src/index.ts";
import type { ClockSource, EffectState, KernelConfig, Microkernel } from "../../../packages/kernel/src/index.ts";
import type { MemoryProjectionStore } from "../../../packages/memory/src/index.ts";
import type { NoteStore } from "../../../packages/notes/src/index.ts";
import type { AsrProvider, AudioMemoPort } from "../../../packages/ports/src/audio/index.ts";
import type { ClipperHttpTransport, DnsLookupFn, WebClipperPort } from "../../../packages/ports/src/clipper/index.ts";
import type { CompartmentEnvelopeStore } from "../../../packages/ports/src/effects/index.ts";
import type { ExecutorIsolationLauncher, ExecutorPort, ExecutorRegistry } from "../../../packages/ports/src/executor/index.ts";
import type { ImeAuthContext, ImeEventInbox, ImePairingService } from "../../../packages/ports/src/ime/index.ts";
import type {
  ConnectorOAuthManager,
  ControlledBackgroundCognitionPort,
  ManagedBrowserPort,
  McpConnectorManager,
  NetDnsLookupFn,
} from "../../../packages/ports/src/index.ts";
import type { ModelPort, SpendPersistenceStore } from "../../../packages/ports/src/model/index.ts";
import type { PrimaryNodeHub } from "./connectors/node-hub.ts";
import type { PaymentApprovalStore } from "./connectors/payment-approval.ts";
import type { SharedSpaceHub } from "./services/shared-space-hub.ts";
import type { SharedSpaceStore } from "./stores/shared-spaces.ts";
import type {
  CredentialVault,
  KekManager,
  OutboundLeakFirewall,
  OutputRedactor,
  PreSendSecretScanner,
  RenewUnlockedKeksParams,
  RenewUnlockedKeksResult,
} from "../../../packages/secrets/src/index.ts";
import type { CognitionPurgeCounters } from "./routes/helpers.ts";
import type { SystemDesktopWsBroadcaster } from "./routes/system-desktop.ts";
import type { LocalTokenController } from "./security/auth.ts";
import type { BrowserSessionManager } from "./security/session-auth.ts";
import type { ActiveWorkStore } from "./s2/active-work-store.ts";
import type { S2AssetRegistry } from "./s2/asset-loader.ts";
import type { CloudConnectService, CloudConnectServiceOptions } from "./services/cloud-connect.ts";
import type { FederationService, FederationServiceOptions } from "./services/federation-service.ts";
import type {
  IdleCognitionScheduler,
  IdleCognitionSchedulerOptions,
} from "./services/idle-cognition-scheduler.ts";
import type { ProactiveTriggerService } from "./services/proactive-trigger-service.ts";
import type { BackgroundCognitionBudgetStore } from "./stores/background-cognition-budget.ts";
import type { BrainExecutorSessionStore } from "./stores/brain-executor-sessions.ts";
import type { CognitionQueryStore } from "./stores/cognition-queries.ts";
import type { DaemonStore } from "./stores/daemon-store.ts";
import type { FlushOutboxOptions, OutboxDeliveryStore } from "./stores/outbox-delivery.ts";

/** Store facades stripped of `.getDatabase()` so HTTP routes cannot touch raw SQLite handles at compile time. */
export type RouteSafeDaemonStore = Omit<DaemonStore, "getDatabase">;
export type RouteSafeMemoryStore = Omit<MemoryProjectionStore, "getDatabase">;
export type RouteSafeNoteStore = Omit<NoteStore, "getDatabase">;
export type RouteSafeCommitmentStore = Omit<CommitmentStore, "getDatabase">;
export type RouteSafeImePairingService = Omit<ImePairingService, "getDatabase">;

export type StartupPhase =
  | "open_kernel"
  | "unlock_kek"
  | "validate_chain"
  | "reconcile_file_effects"
  | "bind_transport";

export type DaemonAuthMethod = "header" | "cookie" | "ws_ticket";

export interface DaemonAuthContext {
  ok: boolean;
  principal?: string;
  isHuman?: boolean;
  /** Optional server-bound space scope restricting non-human or scoped principals to one space. */
  spaceId?: string | null;
  /** How the request was authenticated (used for Cookie CSRF enforcement). */
  authMethod?: DaemonAuthMethod;
}

export interface DaemonAuthRequest {
  authorization?: string;
  tokenHeader?: string;
  cookieHeader?: string;
  remoteAddress?: string;
  origin?: string;
  url: URL;
  method?: string;
}

export type DaemonAuthenticator = (req: DaemonAuthRequest) => Promise<DaemonAuthContext> | DaemonAuthContext;

export type DaemonAuthorizationMode = S2AuthorizationMode;

export interface DaemonDefaultModelConfig {
  provider: string;
  modelId: string;
}

export interface DaemonSessionLockSignal {
  /** Whether the local human session is currently unlocked (default `false` => fail-closed lock). */
  sessionUnlocked?: boolean;
  screenLocked?: boolean;
  idleExpired?: boolean;
  nowMs?: () => number;
}

export interface DaemonConfig {
  dataDir: string;
  /** Defaults to "127.0.0.1". Non-loopback binds require allowNonLoopback: true. */
  host?: string;
  allowNonLoopback?: boolean;
  /** Defaults to 4731. Pass 0 for an OS-assigned ephemeral port. */
  port?: number;
  /** Optional explicit bearer token (>= 16 chars). If omitted and no authenticator is passed, uses a 0600 local token. */
  authToken?: string;
  /** Optional explicit auth hook overriding bearer token verification. */
  authenticator?: DaemonAuthenticator;
  clock?: ClockSource;
  kekMasterKey?: Uint8Array;
  kekPassphrase?: string;
  kekTtlMs?: number;
  /** Periodic unlocked KEK renewal interval in ms (defaults to 6h; pass 0 to disable). */
  kekRenewalIntervalMs?: number;
  /** Optional F-02.07/F-02.08 idle cognition cruise & quiet margin scheduler options. */
  idleCognition?: IdleCognitionSchedulerOptions;
  /** Optional trusted in-process post-turn memory judge for controlled local experiments / authorized models. */
  postTurnMemoryJudge?: PostTurnMemoryJudge;
    /** Optional timeout (ms) for `postTurnMemoryJudge` (defaults to 30_000ms). */
  postTurnMemoryJudgeTimeoutMs?: number;
  /**
   * Default-ON active-turn semantic memory distillation (`true` by default on production daemons;
   * injectable `models`/`modelPort` test harnesses default to opt-in unless `autoPostTurnDistill: true`).
   */
  autoPostTurnDistill?: boolean;
  /** Optional Ring-2 Silan Connect (Cloudflare Relay + Clerk + cloudflared) configuration overrides. */
  cloudConnect?: Partial<
    Pick<
      CloudConnectServiceOptions,
      "defaultRelayUrl" | "defaultClerkIssuer" | "defaultClerkClientId" | "cloudflaredBinaryPath" | "fetchFn" | "spawnFn"
    >
  >;
  kernelConfig?: Partial<Omit<KernelConfig, "dir" | "clock">>;
  spendBudget?: Partial<SpendBudgetConfig>;
  /** Optional injectable pi-ai Models instance (e.g., fauxProvider for deterministic tests/evals). */
  models?: Models;
  /** Optional pre-configured ModelPort overriding default ModelPort creation. */
  modelPort?: ModelPort;
  /** Optional extra or override ExecutorPort adapters registered into ExecutorRegistry. */
  extraExecutors?: readonly ExecutorPort[];
  /** Optional custom CLI isolation launcher overriding default `DaemonExecutorIsolationLauncher`. */
  executorIsolationLauncher?: ExecutorIsolationLauncher;
  /** Require real `bwrap --unshare-all` for external CLI harnesses (default `true`). */
  requireHardCliIsolation?: boolean;
  /** Disable all external CLI harnesses (`codex`/`claude`/`pi`/`acp`/`antigravity`) returning 501 (used in zero-CLI benchmarks). */
  disableExternalHarnesses?: boolean;
  /** Optional command/args/authProfileDir for Antigravity (`agy acp`) executor harness. */
  antigravityCommand?: string;
  antigravityArgs?: readonly string[];
  antigravityAuthProfileDir?: string;
  /** Optional default provider/model pair used by /api/runtime/turn and /api/ime/assist when caller omits them. */
  defaultModel?: DaemonDefaultModelConfig;
  /** Optional pluggable ASR provider for /api/spaces/:spaceId/audio/memo & /api/ime/voice/transcribe. */
  asrProvider?: AsrProvider | null;
  /** Optional DNS lookup & HTTP transport overrides for SSRF-safe WebClipperPort (used in deterministic tests). */
  clipperDnsLookup?: DnsLookupFn;
  clipperTransport?: ClipperHttpTransport;
  /** Optional DNS lookup override & Chromium binary path for Managed Browser / MCP SSRF policy (tests). */
  netDnsLookup?: NetDnsLookupFn;
  browserExecutablePath?: string;
  /** Optional IME DPoP TTL overrides for deterministic testing. */
  imeAccessTokenTtlMs?: number;
  imeRollingRenewalTtlMs?: number;
  maxBodyBytes?: number;
  /** Reverse-proxy trust policy (`true` = loopback proxies, or explicit proxy IP list). Default: false. */
  trustedProxies?: boolean | readonly string[];
  /** Canonical public origin (e.g. `https://silan.example.com`) for reverse-proxied deployments. */
  publicOrigin?: string;
  /** Additional allowed browser origins (exact scheme+host+port) for HTTP/WS origin checks. */
  allowedOrigins?: readonly string[];
  /** Optional built SPA static directory served on single origin after `/health`, `/oauth/*`, and `/api/*`. */
  webDistDir?: string;
  /** Enable debounced directory-level fs.watch hot-reload for `<dataDir>/prompts/` & `harness-policy.json` (default `true`). */
  watchS2Assets?: boolean;
  /** Optional override directory for bundled default `config/s2/` prompt/policy assets (tests). */
  s2DefaultAssetsDir?: string;
  /** Optional S2 authorization mode; defaults to `"legacy_trust_cell"` (production strategy unchanged). */
  authorizationMode?: DaemonAuthorizationMode;
  /** Optional A3-2a-1 detached run storage/execution gate; defaults to `false` (zero schema changes when disabled). */
  enableDetachedRuns?: boolean;
  /** Optional daemon-internal host metrics probe for async subtask elastic admission tests (never caller-supplied). */
  subtaskHostMetricsProbe?: () => {
    readonly cpuCount: number;
    readonly loadAvg1m: number;
    readonly availableMemMb: number;
    readonly totalMemMb: number;
    readonly processRssMb: number;
  };
  /** Optional OS/desktop screen-lock or idle hook wired to `kekManager.renewUnlockedKeks(...)` (fail-closed lock on lock/idle). */
  onSessionLockSignal?: (notify: (signal: DaemonSessionLockSignal) => void) => (() => void) | void;
  /** Optional v1.0 pre-foundation cross-instance federation options (allowLoopbackPeers defaults to false). */
  federation?: FederationServiceOptions;
  onStartupPhase?: (phase: StartupPhase) => void;
}

export type DaemonOptions = DaemonConfig;

export interface DaemonStartupReport {
  phases: StartupPhase[];
  chainValid: boolean;
  chainCount: number;
  unlockedKekIds: string[];
  reconciledEffects: Array<{ effectId: string; state: EffectState; outcomeDetail: string }>;
  reconciledCollaborations?: string[];
  recoveredS2Batches?: Array<{ spaceId: string; batchId: string; fromStatus: string; toStatus: string }>;
  reconciledDetachedAttempts?: Array<{ attemptId: string; runId: string; spaceId: string | null; stopReason: string }>;
  deferredPendingShreds?: Array<{ compartmentId: string; error: string }>;
  skippedGateways?: Array<{ id: string; providerId: string; code: string; reason: string }>;
  appliedUpgradeRollback?: { snapshotId: string; restoredEntries: number };
  authorizationModeTransition?: {
    previousMode: DaemonAuthorizationMode | null;
    currentMode: DaemonAuthorizationMode;
    transitioned: boolean;
    rolledBackFromDefaultB: boolean;
    revokedGrantCount: number;
    revokedGrantIds: string[];
  };
}

export interface PendingShredCompartment {
  compartmentId: string;
  spaceId: string | null;
  pendingRecordIds: string[];
  requestedAtMs: number;
  updatedAtMs: number;
}

export interface PendingChildIsolatedShred {
  runId: string;
  isolatedCompartmentId: string;
  pendingHoldRecordIds: string[];
}

export interface UnifiedCompartmentShredOutcome {
  status?: "Shredded" | "ShredPending";
  shreddedChildRunIds?: string[];
  pendingChildren?: PendingChildIsolatedShred[];
  shreddedRecordIds: string[];
  pendingHoldRecordIds: string[];
  pendingShredRecorded: boolean;
  kekDestroyed: boolean;
  purgedMemoryEntries: number;
  purgedFtsRows: number;
  purgedSuppressions: number;
  invalidatedConversationIds: string[];
  purgedSynthesisRows: number;
  purgedTensionCards: number;
  purgedNotes: number;
  purgedNoteBlocks: number;
  purgedLedgerCommitments: number;
  purgedMarginNotes: number;
  purgedDeliberationDocs: number;
  purgedPreferenceSampleSets: number;
  purgedPlanRuns?: number;
  purgedPlanSteps?: number;
  purgedCapabilityCells?: number;
  purgedWorkspaceGrants?: number;
  purgedImeEvents: number;
  purgedImeCommitments: number;
  purgedClippedSources: number;
  purgedDaemonMandates: number;
  purgedDaemonDeliberations: number;
  purgedDaemonCommitments: number;
  purgedDaemonChatTurns: number;
  purgedDaemonEvents: number;
  purgedPendingEvidence: number;
  purgedPreimageFiles: number;
  tamperedPreimageAlerts: Array<{ fileName: string; observedMode: number; action: string }>;
  revokedSpaceSecrets: number;
  purgedSpaceSecretRows: number;
  tamperedSecretFiles: string[];
  purgedAttemptRows?: number;
  purgedHandoffFiles?: number;
  strippedMcpMemoryClients?: number;
  revokedMcpMemoryClients?: number;
}

export interface DaemonHandle {
  readonly host: string;
  readonly port: number;
  readonly url: string;
  readonly wsUrl: string;
  readonly authToken: string | null;
  readonly startupReport: DaemonStartupReport;
  readonly kernel: Microkernel;
  readonly kekManager: KekManager;
  readonly vault: CredentialVault;
  readonly redactor: OutputRedactor;
  readonly scanner: PreSendSecretScanner;
  readonly leakFirewall: OutboundLeakFirewall;
  readonly store: DaemonStore;
  readonly memoryStore: MemoryProjectionStore;
  readonly noteStore: NoteStore;
  readonly commitmentStore: CommitmentStore;
  readonly marginNoteStore: MarginNoteStore;
  readonly deliberationSearchStore: DeliberationSearchStore;
  readonly planStore: PlanStore;
  readonly playbookStore: PlaybookV2Store;
  readonly seamsStore: SeamsEvolutionStore;
  readonly trustCellStore: TrustCellStore;
  readonly workspaceGrantStore: WorkspaceGrantStore;
  readonly preferenceRecorder: PreferenceRecorder<DaemonAuthRequest>;
  readonly synthesisStore: LivingSynthesisStore;
  readonly tensionStore: TensionCardStore;
  readonly cognitiveRuntime: CognitiveRuntime;
  readonly imePairing: ImePairingService;
  readonly imeInbox: ImeEventInbox;
  readonly clipperPort: WebClipperPort;
  readonly audioPort: AudioMemoPort;
  readonly modelPort: ModelPort;
  readonly envelopeStore: CompartmentEnvelopeStore;
  readonly executorRegistry: ExecutorRegistry;
  readonly browserPort: ManagedBrowserPort;
  readonly mcpManager: McpConnectorManager;
  readonly nodeHub: PrimaryNodeHub;
  readonly paymentApprovalStore: PaymentApprovalStore;
  readonly sharedSpaces: SharedSpaceStore;
  readonly sharedSpaceHub: SharedSpaceHub;
  readonly s2AssetRegistry: S2AssetRegistry;
  readonly outboxDeliveryStore: OutboxDeliveryStore;
  readonly brainExecutorSessions: BrainExecutorSessionStore;
  readonly activeWorkStore: ActiveWorkStore;
  readonly backgroundCognitionBudgetStore: BackgroundCognitionBudgetStore;
  readonly backgroundCognitionPort: ControlledBackgroundCognitionPort;
  readonly idleCognitionScheduler?: IdleCognitionScheduler;
  readonly proactiveTriggerService?: ProactiveTriggerService;
  readonly federationService?: FederationService;
  readonly cloudConnectService?: CloudConnectService;
  /** Controlled KEK TTL renewal bound to an unlocked keychain and active user session (locks & zeroes KEKs on lock/idle). */
  renewUnlockedKeks(params: Omit<RenewUnlockedKeksParams, "kernel">): RenewUnlockedKeksResult;
  /** Deterministic clock-driven outbox flush & WS broadcast helper for detached runs. */
  flushDueOutboxBatches(
    opts?: FlushOutboxOptions,
  ): Array<{ readonly batch: OutboxDeliveryBatch; readonly event: DaemonEvent | null }>;
  /** Live execution policy state (effective mode, source precedence, runtime readiness). */
  getExecutionPolicyState?(): ExecutionPolicyStateResponse;
  /** Returns a SpendPersistenceStore adapter wiring ModelPort directly to daemon.sqlite across restarts. */
  createModelSpendStore(): SpendPersistenceStore;
  close(): Promise<void>;
}

export interface DaemonVariables {
  auth: DaemonAuthContext;
  imeAuth?: ImeAuthContext;
  sharedSpaceId?: string;
}

export interface ActiveCollaborationAbort {
  spaceId: string;
  botIds: string[];
  controller: AbortController;
}

export type ActiveS2RunAbortReason = "user_stop" | "authority_revoked" | "shutdown";

export interface ActiveS2RunAbort {
  spaceId: string | null;
  botId: string | null;
  ownerActorId?: string;
  controller: AbortController;
  steerQueue?: S2MessageQueue;
  abortReason?: ActiveS2RunAbortReason;
  activeGrantIds?: Set<string>;
  activeMountRoots?: Set<string>;
}

export interface PendingTrustEffectMeta {
  spaceId: string;
  compartmentId: string;
  actorScope: string;
  botId: string | null;
  botCompartmentId: string | null;
  actionClass: string;
  targetScope: string;
  bytesChanged: number;
  filesCount: number;
  envelope?: Partial<TrustCellEnvelope>;
  requiredConfirmations?: number;
}

/** Route-safe core storage & Ring-0 kernel slice (no raw `store.getDatabase()` handle). */
export interface RouteStorageCoreDeps {
  dataDir: string;
  daemonHost: string;
  getDaemonPort: () => number;
  prestateBudgetBytes: number;
  kernel: Microkernel;
  store: RouteSafeDaemonStore;
  envelopeStore: CompartmentEnvelopeStore;
  startupReport: DaemonStartupReport;
  wsHub?: SystemDesktopWsBroadcaster;
  requestControlledShutdown?: () => void;
  daemonShutdownSignal?: AbortSignal;
  nowMs: () => number;
}

/** Full internal storage slice (adds raw `DaemonStore` for bootstrap, shred & scrub services). */
export interface StorageCoreDeps extends RouteStorageCoreDeps {
  store: DaemonStore;
}

/** Authentication, browser sessions, Vault, redaction, firewall & post-send secret scrub slice. */
export interface AuthSecurityDeps {
  kekManager: KekManager;
  vault: CredentialVault;
  getRedactorForAuth: (auth: DaemonAuthContext) => OutputRedactor;
  getRedactorForSpace: (spaceId: string) => OutputRedactor;
  getLeakFirewallForAuth: (auth: DaemonAuthContext) => OutboundLeakFirewall;
  getLeakFirewallForSpace: (spaceId: string) => OutboundLeakFirewall;
  getScannerForSpace: (spaceId: string) => PreSendSecretScanner;
  redactor: OutputRedactor;
  scanner: PreSendSecretScanner;
  leakFirewall: OutboundLeakFirewall;
  authenticator: DaemonAuthenticator;
  baseAuthenticator: DaemonAuthenticator;
  localTokenController?: LocalTokenController;
  sessionManager: BrowserSessionManager;
  allowedOrigins?: readonly string[];
  getDynamicAllowedOrigins?: () => readonly string[];
  cloudConnectService?: CloudConnectService;
  webDistDir?: string;
  syncRedactor: () => void;
  scrubPostSendSecret?: (params: {
    space: Space;
    auth?: DaemonAuthContext;
    literalText: string;
    detectedKinds?: readonly string[];
    includeMountedBotPrivateHistory?: boolean;
    includeLegacyBotSessions?: boolean;
  }) => ScrubAccidentResult;
}

/** Space lifecycle, conversations, Shared Spaces & unified compartment erasure slice. */
export interface SpaceConversationDeps {
  sharedSpaces: SharedSpaceStore;
  sharedSpaceHub: SharedSpaceHub;
  teardownSpaceExternalPorts: (spaceId: string) => void;
  purgeCountersRef: CognitionPurgeCounters;
  shredCompartment?: (
    compartmentId: string,
    opts?: { teardownSpace?: boolean },
  ) => UnifiedCompartmentShredOutcome;
  purgeTombstonedSharedRecord?: (
    recordId: string,
    opts?: { vacuumKernel?: boolean },
  ) => { purgedDaemonRows: number; purgedMemoryRows: number };
}

/** Route-safe Memory 2.0, Lineage & Personal Wiki slice (no raw `memoryStore.getDatabase()` handle). */
export interface RouteMemoryWikiDeps {
  memoryStore: RouteSafeMemoryStore;
  cognitionQueries?: CognitionQueryStore;
  synthesisStore: LivingSynthesisStore;
  tensionStore: TensionCardStore;
  commitmentStore: RouteSafeCommitmentStore;
  marginNoteStore: MarginNoteStore;
  deliberationSearchStore: DeliberationSearchStore;
  preferenceRecorder: PreferenceRecorder<DaemonAuthRequest>;
  backgroundCognitionBudgetStore?: BackgroundCognitionBudgetStore;
  backgroundCognitionPort?: BackgroundCognitionInferencePort;
  idleCognitionScheduler?: IdleCognitionScheduler;
  proactiveTriggerService?: ProactiveTriggerService;
  postTurnMemoryJudge?: PostTurnMemoryJudge;
  postTurnMemoryJudgeTimeoutMs?: number;
  autoPostTurnDistill?: boolean;
  backgroundModelHealthTracker?: import("./services/dynamic-background-model.ts").BackgroundModelHealthTracker;
}

/** Full internal Memory & Wiki slice (adds raw `MemoryProjectionStore` & `CommitmentStore` for store/service wiring). */
export interface MemoryWikiDeps extends RouteMemoryWikiDeps {
  memoryStore: MemoryProjectionStore;
  commitmentStore: CommitmentStore;
}

/** Route-safe Notes & read-only folder snapshot slice (no raw `noteStore.getDatabase()` handle). */
export interface RouteNotesDeps {
  noteStore: RouteSafeNoteStore;
  folderSnapshotProvider: FolderSnapshotProvider;
}

/** Full internal Notes slice (adds raw `NoteStore` for bootstrap & port factory wiring). */
export interface NotesDeps extends RouteNotesDeps {
  noteStore: NoteStore;
}

/** Cognition runtime, model routing, Plans, Playbooks, Trust Cells & multi-bot/isolated execution slice. */
export interface CognitionRuntimeDeps {
  planStore: PlanStore;
  playbookStore: PlaybookV2Store;
  seamsStore?: SeamsEvolutionStore;
  trustCellStore: TrustCellStore;
  workspaceGrantStore?: WorkspaceGrantStore;
  pendingTrustEffectMeta: Map<string, PendingTrustEffectMeta>;
  cognitiveRuntime: CognitiveRuntime;
  modelPort: ModelPort;
  executorRegistry: ExecutorRegistry;
  executorIsolationLauncher: ExecutorIsolationLauncher;
  disableExternalHarnesses: boolean;
  hasInjectedModels: boolean;
  initialDefaultModel?: DaemonDefaultModelConfig;
  defaultModel?: DaemonDefaultModelConfig;
  getRuntimeModelSettings: () => RuntimeModelSettings;
  activeIsolatedRunAborts: Map<string, AbortController>;
  activeCollaborationLocks: Set<string>;
  activeCollaborationAborts: Map<string, ActiveCollaborationAbort>;
}

/** S2 Harness v2 active run control & hot-reloaded asset registry slice. */
export interface S2Deps {
  activeS2RunAborts: Map<string, ActiveS2RunAbort>;
  s2AssetRegistry?: S2AssetRegistry;
  authorizationMode?: DaemonAuthorizationMode;
  enableDetachedRuns?: boolean;
  getExecutionPolicyHealth?: () => {
    readonly source: ExecutionPolicyStateResponse["source"];
    readonly fieldSources: ExecutionPolicyStateResponse["fieldSources"];
  };
  getExecutionPolicyState?: () => ExecutionPolicyStateResponse;
  updateExecutionPolicy?: (input: UpdateExecutionPolicyBody) => Promise<ExecutionPolicyStateResponse>;
  subtaskHostMetricsProbe?: () => {
    readonly cpuCount: number;
    readonly loadAvg1m: number;
    readonly availableMemMb: number;
    readonly totalMemMb: number;
    readonly processRssMb: number;
  };
  outboxDeliveryStore?: OutboxDeliveryStore;
  brainExecutorSessions?: BrainExecutorSessionStore;
  activeWorkStore?: ActiveWorkStore;
}

/** Route-safe external ports & connectors slice (no raw `imePairing.getDatabase()` handle). */
export interface RouteConnectorsDeps {
  imePairing: RouteSafeImePairingService;
  imeInbox: ImeEventInbox;
  clipperPort: WebClipperPort;
  audioPort: AudioMemoPort;
  browserPort: ManagedBrowserPort;
  mcpManager: McpConnectorManager;
  connectorOAuth: ConnectorOAuthManager;
  activeConnectorAborts: Map<string, { spaceId: string; accountId: string; controller: AbortController }>;
  nodeHub: PrimaryNodeHub;
  federationService?: FederationService;
  paymentApprovalStore?: PaymentApprovalStore;
  netDnsLookup?: NetDnsLookupFn;
}

/** Full external ports & connectors slice (adds raw `ImePairingService` for bootstrap). */
export interface ConnectorsDeps extends RouteConnectorsDeps {
  imePairing: ImePairingService;
  paymentApprovalStore: PaymentApprovalStore;
}

/** Route-safe composition of all daemon domain slices (zero raw SQLite `.getDatabase()` handles exposed). */
export interface RouteSafeDaemonDeps
  extends RouteStorageCoreDeps,
    AuthSecurityDeps,
    SpaceConversationDeps,
    RouteMemoryWikiDeps,
    RouteNotesDeps,
    CognitionRuntimeDeps,
    S2Deps,
    RouteConnectorsDeps {}

/** Full internal daemon dependency graph (composed from all 8 domain slices; backward-compatible with `createDaemon`). */
export interface DaemonDeps
  extends StorageCoreDeps,
    AuthSecurityDeps,
    SpaceConversationDeps,
    MemoryWikiDeps,
    NotesDeps,
    CognitionRuntimeDeps,
    S2Deps,
    ConnectorsDeps {}

export type DaemonRouterDeps = DaemonDeps;

export const SYSTEM_AUDIT_COMPARTMENT = "system:audit";
export const HUMAN_PORT_ID = "human-port";
export const DAEMON_PORT_ID = "daemon-port";

export function isIsolatedCompartmentId(compartmentId: string): boolean {
  const lower = compartmentId.toLowerCase();
  return lower.startsWith("cmp_isolated_") || lower.startsWith("cmp_review_");
}

export function isReservedCompartmentId(compartmentId: string): boolean {
  const lower = compartmentId.toLowerCase();
  return lower.startsWith("system:") || lower.startsWith("sys:") || isIsolatedCompartmentId(compartmentId);
}

/** Blocks `cmp_shared_*` strictly for newly created personal Spaces while preserving legacy pre-v0.5 personal Spaces (`R3-10`). */
export function isReservedNewPersonalCompartmentId(compartmentId: string): boolean {
  return isReservedCompartmentId(compartmentId) || compartmentId.toLowerCase().startsWith("cmp_shared_");
}

const SAFE_COMPARTMENT_SEGMENT_RX = /^[A-Za-z0-9._:+-]{1,128}$/;

/** Returns true iff `compartmentId` matches the safe 1..128 ASCII artifact path-segment contract (rejects `.`, `..`, non-ASCII, and path separators, `E4QA-H2`). */
export function isSafeCompartmentPathSegment(compartmentId: string): boolean {
  return SAFE_COMPARTMENT_SEGMENT_RX.test(compartmentId) && compartmentId !== "." && !compartmentId.includes("..");
}

/**
 * Safely derives a pure-ASCII compartment ID for a personal Space (`E4QA-H2`).
 * Preserves `cmp_space_global` and `cmp_${spaceId}` when valid ASCII `<= 128` chars without `..`;
 * otherwise derives deterministic pure-ASCII `cmp_u_${sha256(spaceId).slice(0, 24)}`.
 */
export function derivePersonalSpaceCompartmentId(spaceId: string): string {
  if (spaceId === "global") return "cmp_space_global";
  const candidate = `cmp_${spaceId}`;
  if (isSafeCompartmentPathSegment(candidate)) return candidate;
  const digest = crypto.createHash("sha256").update(spaceId, "utf8").digest("hex").slice(0, 24);
  return `cmp_u_${digest}`;
}
