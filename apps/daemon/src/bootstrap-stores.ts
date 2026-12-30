import type http from "node:http";
import path from "node:path";
import {
  CommitmentStore,
  DeliberationSearchStore,
  initMemoryDistillerSchema,
  initPersonalWikiCompilerSchema,
  LivingSynthesisStore,
  MarginNoteStore,
  PlanStore,
  PlaybookV2Store,
  purgeCompartmentIngestWatermarksInTx,
  purgeCompartmentWikiBatchesInTx,
  purgeCompartmentWorkspaceGrantsInTx,
  SeamsEvolutionStore,
  TensionCardStore,
  TrustCellStore,
  WorkspaceGrantStore,
} from "../../../packages/cognition/src/index.ts";
import {
  PERSONAL_KNOWLEDGE_COMPARTMENT_ID,
} from "../../../packages/contracts/src/index.ts";
import type { Microkernel } from "../../../packages/kernel/src/index.ts";
import { deleteNoteEmbeddingsInTx, MemoryProjectionStore } from "../../../packages/memory/src/index.ts";
import { NoteStore } from "../../../packages/notes/src/index.ts";
import {
  CALDAV_WRITE_PORT_ID,
  ControlledBackgroundCognitionPort,
  EMAIL_SMTP_PORT_ID,
  SHARED_SPACE_SYNC_PORT_ID,
  type CompartmentEnvelopeStore,
  type DirectModelResolver,
  type ExecutorRegistry,
  type ModelPort,
  type NetDnsLookupFn,
  type NodeIdentityKeypair,
} from "../../../packages/ports/src/index.ts";
import {
  getPatternOnlyLeakFirewall,
  getPatternOnlySecretScanner,
  OutboundLeakFirewall,
  OutputRedactor,
  PreSendSecretScanner,
  type CredentialVault,
} from "../../../packages/secrets/src/index.ts";
import { registerAcpExecutorPort } from "./runtime/collaboration-bootstrap.ts";
import { DaemonExecutorIsolationLauncher } from "./runtime/executor-isolation-launcher.ts";
import type { PrimaryNodeHub } from "./connectors/node-hub.ts";
import {
  createAttachedPaymentApprovalStore,
  ensurePaymentApprovalPortRegistered,
  type PaymentApprovalStore,
} from "./connectors/payment-approval.ts";
import { SharedSpaceHub } from "./services/shared-space-hub.ts";
import { purgeTombstonedSharedRecordProjections } from "./services/shared-space-ingest.ts";
import {
  attachBackgroundCognitionBudgetStoreForShred,
  getDefaultShredParticipantRegistry,
} from "./services/shred-participants.ts";
import {
  createProactiveTriggerShredParticipant,
  type ProactiveTriggerService,
} from "./services/proactive-trigger-service.ts";
import { ActiveWorkStore } from "./s2/active-work-store.ts";
import { BackgroundCognitionBudgetStore } from "./stores/background-cognition-budget.ts";
import { BrainExecutorSessionStore } from "./stores/brain-executor-sessions.ts";
import { OutboxDeliveryStore } from "./stores/outbox-delivery.ts";
import { SharedSpaceStore } from "./stores/shared-spaces.ts";
import type { CognitionPurgeCounters } from "./routes/helpers.ts";
import { initPreferenceSampleSetsSchema, purgeCompartmentPreferenceSampleSetsInTx } from "./stores/preference-samples.ts";
import { CognitionQueryStore } from "./stores/cognition-queries.ts";
import type { DaemonStore } from "./stores/daemon-store.ts";
import { DAEMON_PORT_ID, HUMAN_PORT_ID, type DaemonAuthContext } from "./types.ts";
import { registerWaveC2Ports } from "./connectors/bootstrap.ts";
import type { WsHub } from "./runtime/ws-hub.ts";

export function registerDaemonPorts(kernel: Microkernel): void {
  kernel.registerPort({
    id: HUMAN_PORT_ID,
    kind: "human",
    trusted: true,
    externalEgress: false,
    physicalCeiling: "pure_read",
    allowedProvenance: ["stated", "verified"],
  });
  kernel.registerPort({
    id: DAEMON_PORT_ID,
    kind: "deterministic",
    trusted: true,
    externalEgress: false,
    physicalCeiling: "reversible",
    allowedProvenance: ["stated", "verified", "claimed", "inferred"],
  });
  registerAcpExecutorPort(kernel);
  registerWaveC2Ports(kernel);
  for (const id of [EMAIL_SMTP_PORT_ID, CALDAV_WRITE_PORT_ID]) {
    kernel.registerPort({
      id,
      kind: "deterministic",
      trusted: false,
      externalEgress: true,
      physicalCeiling: "irreversible",
      allowedProvenance: ["claimed", "inferred"],
    });
  }
  kernel.registerPort({
    id: SHARED_SPACE_SYNC_PORT_ID,
    kind: "deterministic",
    trusted: false,
    externalEgress: true,
    physicalCeiling: "irreversible",
    allowedProvenance: ["peer", "claimed", "inferred"],
  });
  ensurePaymentApprovalPortRegistered(kernel);
}

/** Explicitly initializes the shared `PaymentApprovalStore` on `daemon.sqlite` and registers Forget wiring. */
export function initializePaymentApprovalStore(params: {
  store: DaemonStore;
  nowMs: () => number;
}): { readonly paymentApprovalStore: PaymentApprovalStore; detach(): void } {
  return createAttachedPaymentApprovalStore(params);
}

export function createInitialPurgeCounters(): CognitionPurgeCounters {
  return {
    synthesisRows: 0,
    tensionCards: 0,
    notes: 0,
    noteBlocks: 0,
    ledgerCommitments: 0,
    marginNotes: 0,
    deliberationDocs: 0,
    preferenceSampleSets: 0,
    planRuns: 0,
    planSteps: 0,
    capabilityCells: 0,
    workspaceGrants: 0,
    workspaceGrantIds: [],
  };
}

export interface DaemonCognitionStores {
  memoryStore: MemoryProjectionStore;
  cognitionQueries: CognitionQueryStore;
  synthesisStore: LivingSynthesisStore;
  tensionStore: TensionCardStore;
  noteStore: NoteStore;
  commitmentStore: CommitmentStore;
  marginNoteStore: MarginNoteStore;
  deliberationSearchStore: DeliberationSearchStore;
  planStore: PlanStore;
  playbookStore: PlaybookV2Store;
  seamsStore: SeamsEvolutionStore;
  trustCellStore: TrustCellStore;
  workspaceGrantStore: WorkspaceGrantStore;
  close(): void;
}

export function initializeCognitionStores(params: {
  dataDir: string;
  store: DaemonStore;
  nowMs: () => number;
  purgeCountersRef: CognitionPurgeCounters;
  enableWorkspaceGrants?: boolean;
  onExtraPurgeInTx?: (cmpId: string, botId: string | undefined) => void;
}): DaemonCognitionStores {
  const { dataDir, store, nowMs, purgeCountersRef, onExtraPurgeInTx } = params;
  let synthesisStore: LivingSynthesisStore | null = null;
  let tensionStore: TensionCardStore | null = null;
  let noteStore: NoteStore | null = null;
  let commitmentStore: CommitmentStore | null = null;
  let marginNoteStore: MarginNoteStore | null = null;
  let deliberationSearchStore: DeliberationSearchStore | null = null;
  let planStore: PlanStore | null = null;
  let playbookStore: PlaybookV2Store | null = null;
  let seamsStore: SeamsEvolutionStore | null = null;
  let trustCellStore: TrustCellStore | null = null;

  const memoryStore = new MemoryProjectionStore({
    dbPath: path.join(dataDir, "cognition.sqlite"),
    nowMs,
    resolveSpaceStrictCompartmentId: (spaceId) => {
      const sp = store.getSpace(spaceId);
      return sp?.spaceKind === "shared" ? sp.compartmentId : null;
    },
    listStrictCompartmentIds: () =>
      store.listSpaces({ includeArchived: true }).filter((s) => s.spaceKind === "shared").map((s) => s.compartmentId),
    onPurgeCompartmentInTx: (cmpId, db) => {
      const owningBot = store.bots.getBotByCompartment(cmpId);
      purgeCountersRef.synthesisRows = synthesisStore?.purgeCompartment(cmpId, { inExistingTx: true }) ?? 0;
      purgeCountersRef.tensionCards = tensionStore?.purgeCompartment(cmpId, { inExistingTx: true }) ?? 0;
      const nRes = noteStore?.purgeCompartmentNotes(cmpId, { botId: owningBot?.id, inExistingTx: true });
      purgeCountersRef.notes = nRes?.deletedNotes ?? 0;
      purgeCountersRef.noteBlocks = nRes?.deletedBlocks ?? 0;
      if (nRes?.strippedNoteIds && nRes.strippedNoteIds.length > 0) {
        deleteNoteEmbeddingsInTx(db, nRes.strippedNoteIds);
      }
      purgeCompartmentIngestWatermarksInTx(db, cmpId);
      purgeCompartmentWikiBatchesInTx(db, cmpId);
      const cRes = commitmentStore?.purgeCompartmentCommitments(cmpId, { inExistingTx: true });
      purgeCountersRef.ledgerCommitments = cRes?.deletedCommitments ?? 0;
      const mRes = marginNoteStore?.purgeCompartmentMarginNotes(cmpId, { inExistingTx: true });
      purgeCountersRef.marginNotes = mRes?.deletedMarginNotes ?? 0;
      purgeCountersRef.deliberationDocs = deliberationSearchStore?.purgeCompartment(cmpId, { inExistingTx: true }) ?? 0;
      purgeCountersRef.preferenceSampleSets = purgeCompartmentPreferenceSampleSetsInTx(db, cmpId);
      const pRes = planStore?.purgeCompartment(cmpId, { botId: owningBot?.id, inExistingTx: true });
      purgeCountersRef.planRuns = pRes?.deletedRuns ?? 0;
      purgeCountersRef.planSteps = pRes?.deletedSteps ?? 0;
      const pbRes = playbookStore?.purgeCompartment(cmpId, { botId: owningBot?.id, inExistingTx: true });
      const seamsRes = seamsStore?.purgeCompartment(cmpId, { botId: owningBot?.id, inExistingTx: true });
      purgeCountersRef.playbookEntityIds = [...(pbRes?.deletedEntityIds ?? []), ...(seamsRes?.deletedEntityIds ?? [])];
      purgeCountersRef.capabilityCells = trustCellStore?.purgeCompartment(cmpId, { botId: owningBot?.id, inExistingTx: true }) ?? 0;
      const wgRes = purgeCompartmentWorkspaceGrantsInTx(db, cmpId, { spaceId: store.getSpaceByCompartment(cmpId)?.id });
      purgeCountersRef.workspaceGrants = wgRes.deletedGrants;
      purgeCountersRef.workspaceGrantIds = wgRes.deletedGrantIds;
      onExtraPurgeInTx?.(cmpId, owningBot?.id);
    },
  });

  const cognitionDb = memoryStore.getDatabase();
  initPreferenceSampleSetsSchema(cognitionDb);
  initMemoryDistillerSchema(cognitionDb);
  initPersonalWikiCompilerSchema(cognitionDb);
  synthesisStore = new LivingSynthesisStore({ db: cognitionDb });
  tensionStore = new TensionCardStore({ db: cognitionDb });
  noteStore = new NoteStore({ db: cognitionDb, nowMs });
  commitmentStore = new CommitmentStore({ db: cognitionDb, nowMs });
  marginNoteStore = new MarginNoteStore({
    db: cognitionDb,
    nowMs,
    dailyBudgetUsd: store.getSpendBudget().dailyLimitUsd,
    getDailyBudgetUsd: () => store.getSpendBudget().dailyLimitUsd,
  });
  deliberationSearchStore = new DeliberationSearchStore({ db: cognitionDb });
  planStore = new PlanStore({ db: cognitionDb, nowMs });
  playbookStore = new PlaybookV2Store({ db: cognitionDb, nowMs });
  seamsStore = new SeamsEvolutionStore({ db: cognitionDb, nowMs });
  trustCellStore = new TrustCellStore({ db: cognitionDb, nowMs });
  const workspaceGrantStore = new WorkspaceGrantStore({
    db: cognitionDb,
    nowMs,
    enableSchemaInit: params.enableWorkspaceGrants === true,
  });

  // Backfill existing deliberations & legacy daemon commitments into Ring-1.5 FTS5 indexes
  for (const sp of store.listSpaces({ includeArchived: true })) {
    for (const dlb of store.listDeliberations(sp.id)) {
      deliberationSearchStore.indexDeliberation(dlb, sp.compartmentId);
    }
    for (const c of store.listCommitments(sp.id)) {
      if (!commitmentStore.getCommitment(c.id)) {
        commitmentStore.createCommitment({ ...c, compartmentId: sp.compartmentId, nowMs: c.createdAtMs });
      }
    }
  }

  const cognitionQueries = new CognitionQueryStore(memoryStore);

  return {
    memoryStore,
    cognitionQueries,
    synthesisStore,
    tensionStore,
    noteStore,
    commitmentStore,
    marginNoteStore,
    deliberationSearchStore,
    planStore,
    playbookStore,
    seamsStore,
    trustCellStore,
    workspaceGrantStore,
    close() {
      deliberationSearchStore?.close();
      marginNoteStore?.close();
      commitmentStore?.close();
      noteStore?.close();
      tensionStore?.close();
      synthesisStore?.close();
      memoryStore.close();
    },
  };
}

export interface RedactorManager {
  redactor: OutputRedactor;
  leakFirewall: OutboundLeakFirewall;
  syncRedactor: () => void;
  getRedactorForAuth: (auth: DaemonAuthContext) => OutputRedactor;
  getRedactorForSpace: (spaceId: string) => OutputRedactor;
  getLeakFirewallForAuth: (auth: DaemonAuthContext) => OutboundLeakFirewall;
  getLeakFirewallForSpace: (spaceId: string) => OutboundLeakFirewall;
  getScannerForSpace: (spaceId: string) => PreSendSecretScanner;
  clearAll: () => void;
}

export function createRedactorManager(
  getVault: () => CredentialVault | null,
  scanner: PreSendSecretScanner,
  onSync?: (entries: ReadonlyArray<{ id: string; name: string; value: string }>) => void,
): RedactorManager {
  const redactor = new OutputRedactor();
  const globalRedactor = new OutputRedactor();
  const emptyRedactor = new OutputRedactor();
  const spaceRedactors = new Map<string, OutputRedactor>();
  const leakFirewall = new OutboundLeakFirewall();
  const globalFirewall = new OutboundLeakFirewall();
  const spaceFirewalls = new Map<string, OutboundLeakFirewall>();
  const spaceScanners = new Map<string, PreSendSecretScanner>();

  const clearAll = () => {
    redactor.clear();
    globalRedactor.clear();
    for (const r of spaceRedactors.values()) r.clear();
    spaceRedactors.clear();
    leakFirewall.clearKnownSecrets();
    globalFirewall.clearKnownSecrets();
    for (const fw of spaceFirewalls.values()) fw.clearKnownSecrets();
    spaceFirewalls.clear();
    for (const sc of spaceScanners.values()) sc.setKnownSecrets([]);
    spaceScanners.clear();
  };

  const syncRedactor = () => {
    const vault = getVault();
    if (!vault) return;
    const entries = vault.exportActiveRedactionEntries();
    const globalEntries = vault.exportActiveRedactionEntries({ spaceId: null });
    redactor.replaceAll(entries);
    globalRedactor.replaceAll(globalEntries);
    leakFirewall.setKnownSecrets(entries);
    globalFirewall.setKnownSecrets(globalEntries);
    scanner.setKnownSecrets(entries);
    onSync?.(entries);
    for (const r of spaceRedactors.values()) r.clear();
    spaceRedactors.clear();
    for (const fw of spaceFirewalls.values()) fw.clearKnownSecrets();
    spaceFirewalls.clear();
    for (const sc of spaceScanners.values()) sc.setKnownSecrets([]);
    spaceScanners.clear();
  };

  const getRedactorForSpace = (spaceId: string): OutputRedactor => {
    let scoped = spaceRedactors.get(spaceId);
    const vault = getVault();
    if (!scoped && vault) {
      scoped = new OutputRedactor();
      scoped.replaceAll(vault.exportActiveRedactionEntries({ spaceId, includeGlobal: false }));
      spaceRedactors.set(spaceId, scoped);
    }
    return scoped ?? emptyRedactor;
  };

  const getRedactorForAuth = (auth: DaemonAuthContext): OutputRedactor => {
    if (auth.isHuman && auth.spaceId === undefined) return redactor;
    if (auth.isHuman && auth.spaceId === null) return globalRedactor;
    if (auth.isHuman && typeof auth.spaceId === "string") return getRedactorForSpace(auth.spaceId);
    return emptyRedactor;
  };

  const getLeakFirewallForSpace = (spaceId: string): OutboundLeakFirewall => {
    let scoped = spaceFirewalls.get(spaceId);
    const vault = getVault();
    if (!scoped && vault) {
      scoped = new OutboundLeakFirewall();
      scoped.setKnownSecrets(vault.exportActiveRedactionEntries({ spaceId, includeGlobal: false }));
      spaceFirewalls.set(spaceId, scoped);
    }
    return scoped ?? getPatternOnlyLeakFirewall();
  };

  const getLeakFirewallForAuth = (auth: DaemonAuthContext): OutboundLeakFirewall => {
    if (auth.isHuman && auth.spaceId === undefined) return leakFirewall;
    if (auth.isHuman && auth.spaceId === null) return globalFirewall;
    if (auth.isHuman && typeof auth.spaceId === "string") return getLeakFirewallForSpace(auth.spaceId);
    return getPatternOnlyLeakFirewall();
  };

  const getScannerForSpace = (spaceId: string): PreSendSecretScanner => {
    let scoped = spaceScanners.get(spaceId);
    const vault = getVault();
    if (!scoped && vault) {
      scoped = new PreSendSecretScanner();
      scoped.setKnownSecrets(vault.exportActiveRedactionEntries({ spaceId, includeGlobal: false }));
      spaceScanners.set(spaceId, scoped);
    }
    return scoped ?? getPatternOnlySecretScanner();
  };

  return {
    redactor,
    leakFirewall,
    syncRedactor,
    getRedactorForAuth,
    getRedactorForSpace,
    getLeakFirewallForAuth,
    getLeakFirewallForSpace,
    getScannerForSpace,
    clearAll,
  };
}

export function createSharedSpaceStoreWithBootRecovery(params: {
  kernel: Microkernel;
  store: DaemonStore;
  memoryStore: MemoryProjectionStore;
  envelopeStore: CompartmentEnvelopeStore;
  nowMs: () => number;
}): SharedSpaceStore {
  const sharedSpaces = new SharedSpaceStore({
    db: params.store.getDatabase(),
    cognitionDb: params.memoryStore.getDatabase(),
    envelopeStore: params.envelopeStore,
    nowMs: params.nowMs,
  });
  sharedSpaces.recoverDisclosureLedgerOnBoot(params.kernel);
  return sharedSpaces;
}

export function sweepShreddedSharedRecordsOnStartup(params: {
  kernel: Microkernel;
  store: DaemonStore;
  memoryStore: MemoryProjectionStore;
  sharedSpaces: SharedSpaceStore;
}): void {
  const recIds = new Set<string>(params.sharedSpaces.listAllSyncRecordIds());
  try {
    const memRows = params.memoryStore
      .getDatabase()
      .prepare(`SELECT DISTINCT truth_record_id FROM memory_entries WHERE truth_record_id LIKE 'shrec:%'`)
      .all() as Array<{ truth_record_id: string }>;
    for (const r of memRows) recIds.add(r.truth_record_id);
  } catch { /* ignore */ }
  for (const recId of recIds) {
    if (params.kernel.getHoldShredState(recId) === "Shredded") {
      purgeTombstonedSharedRecordProjections({ ...params, recordId: recId, vacuumKernel: true });
    }
  }
}

export function initializeSharedSpaceRuntime(params: {
  kernel: Microkernel;
  store: DaemonStore;
  memoryStore: MemoryProjectionStore;
  envelopeStore: CompartmentEnvelopeStore;
  existingSharedSpaces?: SharedSpaceStore;
  selfIdentity: NodeIdentityKeypair;
  getDaemonHost: () => string;
  getDaemonPort: () => number;
  dnsLookup?: NetDnsLookupFn;
  onWholeSpaceShred?: (compartmentId: string) => { status?: "Shredded" | "ShredPending" } | void;
  nowMs: () => number;
}): { sharedSpaces: SharedSpaceStore; sharedSpaceHub: SharedSpaceHub; rehydrateRelays: () => void } {
  const sharedSpaces =
    params.existingSharedSpaces ??
    new SharedSpaceStore({
      db: params.store.getDatabase(),
      cognitionDb: params.memoryStore.getDatabase(),
      envelopeStore: params.envelopeStore,
      nowMs: params.nowMs,
    });
  if (!params.existingSharedSpaces) sharedSpaces.recoverDisclosureLedgerOnBoot(params.kernel);
  const sharedSpaceHub = new SharedSpaceHub({
    selfIdentity: params.selfIdentity,
    kernel: params.kernel,
    store: params.store,
    memoryStore: params.memoryStore,
    sharedSpaces,
    getDaemonHost: params.getDaemonHost,
    getDaemonPort: params.getDaemonPort,
    dnsLookup: params.dnsLookup,
    onWholeSpaceShred: params.onWholeSpaceShred,
    nowMs: params.nowMs,
  });
  return {
    sharedSpaces,
    sharedSpaceHub,
    rehydrateRelays: () => {
      for (const sp of sharedSpaces.listSharedSpaces()) {
        if (sp.status === "active" && sp.relayUrl) void sharedSpaceHub.ensureRelaySubscription(sp);
      }
    },
  };
}

export interface DaemonContinuityAndOutboxStores {
  readonly outboxDeliveryStore: OutboxDeliveryStore;
  readonly brainExecutorSessions: BrainExecutorSessionStore;
  readonly activeWorkStore: ActiveWorkStore;
  detach(): void;
}

const continuityStoresByDaemonStore = new WeakMap<
  DaemonStore,
  {
    readonly outboxDeliveryStore: OutboxDeliveryStore;
    readonly brainExecutorSessions: BrainExecutorSessionStore;
    readonly activeWorkStore: ActiveWorkStore;
  }
>();

function ensureContinuityShredParticipantsRegistered(): void {
  const registry = getDefaultShredParticipantRegistry();
  registry.register(
    {
      id: "brain-executor-sessions",
      phase: "pre_store_purge",
      priority: 40,
      purge(ctx) {
        const entry = continuityStoresByDaemonStore.get(ctx.store);
        if (!entry) return;
        const res = entry.brainExecutorSessions.purgeByCompartment(
          ctx.compartmentId,
          path.join(ctx.dataDir, "artifacts"),
          { skipVacuum: true },
        );
        return {
          deletedRows: res.deletedSlots,
          deletedFiles: res.deletedFiles,
          detail: { purgedSlotKeys: res.purgedSlotKeys },
        };
      },
    },
    { replace: true },
  );
  registry.register(
    {
      id: "outbox-delivery",
      phase: "post_store_purge",
      priority: 40,
      purge(ctx) {
        const entry = continuityStoresByDaemonStore.get(ctx.store);
        if (!entry) return;
        const res = entry.outboxDeliveryStore.purgeByCompartment(ctx.compartmentId, {
          spaceId: ctx.spaceId,
        });
        const forgottenIds = new Set<string>([
          ctx.compartmentId,
          ...(ctx.spaceId ? [ctx.spaceId] : []),
          ...ctx.sourceSnapshot.sourceMemoryIds,
          ...ctx.sourceSnapshot.sourceNoteIds,
          ...ctx.sourceSnapshot.derivedMemoryIds,
        ]);
        const snippets = [...ctx.sourceSnapshot.sourceNoteSnippets, ...ctx.sourceSnapshot.sourceEvidenceQuotes];
        const derived = entry.outboxDeliveryStore.purgeDerivedBySnapshot({
          compartmentId: ctx.compartmentId,
          derivedConversationIds: ctx.botId === null ? ctx.sourceSnapshot.derivedConversationIds : undefined,
          derivedTurnIds: ctx.sourceSnapshot.derivedTurnIds,
          forgottenIds,
          snippets,
        });
        return { deletedRows: res.deletedItems + res.deletedCursors + derived.deletedItems + derived.deletedCursors };
      },
    },
    { replace: true },
  );
  registry.register(
    {
      id: "active-work-store",
      phase: "post_store_purge",
      priority: 41,
      purge(ctx) {
        const entry = continuityStoresByDaemonStore.get(ctx.store);
        if (!entry) return;
        const res = entry.activeWorkStore.purgeByCompartment(ctx.compartmentId, { skipVacuum: true });
        const forgottenIds = new Set<string>([
          ctx.compartmentId,
          ...(ctx.spaceId ? [ctx.spaceId] : []),
          ...ctx.sourceSnapshot.sourceMemoryIds,
          ...ctx.sourceSnapshot.sourceNoteIds,
          ...ctx.sourceSnapshot.derivedMemoryIds,
        ]);
        const snippets = [...ctx.sourceSnapshot.sourceNoteSnippets, ...ctx.sourceSnapshot.sourceEvidenceQuotes];
        const derived = entry.activeWorkStore.purgeDerivedBySnapshot({
          compartmentId: ctx.compartmentId,
          derivedConversationIds: ctx.botId === null ? ctx.sourceSnapshot.derivedConversationIds : undefined,
          forgottenIds,
          snippets,
          skipVacuum: true,
        });
        return { deletedRows: res.deleted + derived.deleted };
      },
    },
    { replace: true },
  );
}

/**
 * Instantiates `OutboxDeliveryStore` (gated by `enableDetachedRuns` — 0 DDL when disabled),
 * `BrainExecutorSessionStore`, and `ActiveWorkStore`, and registers their compartment shred
 * participants onto `getDefaultShredParticipantRegistry()` in a multi-daemon-safe manner.
 */
export function initializeContinuityAndOutboxStores(params: {
  store: DaemonStore;
  nowMs: () => number;
  enableDetachedRuns: boolean;
}): DaemonContinuityAndOutboxStores {
  const db = params.store.getDatabase();
  const outboxDeliveryStore = new OutboxDeliveryStore(db, params.nowMs, {
    enableDetachedRuns: params.enableDetachedRuns,
  });
  const brainExecutorSessions = new BrainExecutorSessionStore(db, { nowMs: params.nowMs });
  const activeWorkStore = new ActiveWorkStore(db, { nowMs: params.nowMs });
  continuityStoresByDaemonStore.set(params.store, {
    outboxDeliveryStore,
    brainExecutorSessions,
    activeWorkStore,
  });
  ensureContinuityShredParticipantsRegistered();
  return {
    outboxDeliveryStore,
    brainExecutorSessions,
    activeWorkStore,
    detach() {
      continuityStoresByDaemonStore.delete(params.store);
    },
  };
}

export interface DaemonBackgroundCognitionServices {
  readonly backgroundCognitionBudgetStore: BackgroundCognitionBudgetStore;
  readonly backgroundCognitionPort: ControlledBackgroundCognitionPort;
  close(): void;
}

/**
 * Instantiates the shared `BackgroundCognitionBudgetStore` (on `daemon.sqlite`) and
 * hard-locked `ControlledBackgroundCognitionPort` enforcing all six `D3③` guardrails:
 * mandatory `requireHardIsolation: true` bwrap launcher, real `OutboundLeakFirewall`,
 * dual-layer global+space `OutputRedactor`, compartment/shred authorization, and budget gate.
 */
export function initializeBackgroundCognitionServices(params: {
  dataDir: string;
  daemonHost: string;
  getDaemonPort: () => number;
  store: DaemonStore;
  memoryStore: MemoryProjectionStore;
  executorRegistry: ExecutorRegistry;
  modelPort: ModelPort;
  leakFirewall: OutboundLeakFirewall;
  redactor: OutputRedactor;
  globalRedactor: OutputRedactor;
  scanner: PreSendSecretScanner;
  defaultModel?: { provider: string; modelId: string };
  resolveDirectModel?: DirectModelResolver;
  nowMs: () => number;
}): DaemonBackgroundCognitionServices {
  const { store, memoryStore, nowMs } = params;
  const backgroundCognitionBudgetStore = new BackgroundCognitionBudgetStore({
    db: store.getDatabase(),
    nowMs,
  });
  const detachShred = attachBackgroundCognitionBudgetStoreForShred(store, backgroundCognitionBudgetStore);
  const hardIsolationLauncher = new DaemonExecutorIsolationLauncher({
    requireHardIsolation: true,
    silanDataDir: params.dataDir,
    daemonHost: params.daemonHost,
    getDaemonPort: params.getDaemonPort,
  });
  const isCompartmentBlocked = (cmpId: string): boolean =>
    store.isCompartmentShredded(cmpId) ||
    memoryStore.isCompartmentShredded(cmpId) ||
    store.getPendingShredCompartment(cmpId) !== null;

  const backgroundCognitionPort = new ControlledBackgroundCognitionPort({
    mode: "controlled_harness",
    silanDataDir: params.dataDir,
    executorRegistry: params.executorRegistry,
    isolationLauncher: hardIsolationLauncher,
    modelPort: params.modelPort,
    leakFirewall: params.leakFirewall,
    redactor: params.globalRedactor,
    outboundRedactor: params.redactor,
    scanner: params.scanner,
    ...(params.resolveDirectModel ? { resolveDirectModel: params.resolveDirectModel } : {}),
    ...(params.defaultModel ? { directModelFallback: params.defaultModel } : {}),
    authorizeCompartments: ({ spaceId, compartmentId, sourceCompartmentIds }) => {
      if (isCompartmentBlocked(compartmentId)) {
        return { allowed: false, reason: `CompartmentShredded: '${compartmentId}'` };
      }
      for (const srcCmp of sourceCompartmentIds) {
        if (isCompartmentBlocked(srcCmp)) {
          return { allowed: false, reason: `SourceCompartmentShredded: '${srcCmp}'` };
        }
      }
      if (spaceId !== null) {
        const sp = store.getSpace(spaceId);
        if (!sp || sp.status === "dropped" || sp.lifecycleState !== "active") {
          return { allowed: false, reason: `SpaceUnavailable: '${spaceId}'` };
        }
        if (sp.compartmentId !== compartmentId) {
          return { allowed: false, reason: "SpaceCompartmentMismatch" };
        }
        if (sourceCompartmentIds.some((c) => c !== sp.compartmentId)) {
          return { allowed: false, reason: "CrossSpaceCompartmentDenied: sourceCompartmentIds must match target space" };
        }
        return { allowed: true };
      }
      if (compartmentId !== PERSONAL_KNOWLEDGE_COMPARTMENT_ID) {
        return { allowed: false, reason: "UnscopedCompartmentDenied" };
      }
      // R1-M7: Fail-closed whitelist for cmp_personal background inference (active non-shared Spaces or shareWithBrain active Bots only).
      for (const srcCmp of sourceCompartmentIds) {
        if (srcCmp === PERSONAL_KNOWLEDGE_COMPARTMENT_ID) continue;
        const ownerSp = store.getSpaceByCompartment(srcCmp);
        if (ownerSp) {
          if (ownerSp.spaceKind !== "shared" && ownerSp.status !== "dropped" && ownerSp.lifecycleState === "active") {
            continue;
          }
          return { allowed: false, reason: `CrossSpaceCompartmentDenied: '${srcCmp}' cannot enter personal wiki background inference` };
        }
        const ownerBot = store.bots.getBotByCompartment(srcCmp);
        if (ownerBot) {
          if (ownerBot.disclosurePolicy.shareWithBrain === true && ownerBot.lifecycleState === "active") {
            continue;
          }
          return { allowed: false, reason: `CrossSpaceCompartmentDenied: bot '${ownerBot.id}' cannot enter personal wiki background inference` };
        }
        return { allowed: false, reason: `CrossSpaceCompartmentDenied: unknown source compartment '${srcCmp}' denied fail-closed` };
      }
      return { allowed: true };
    },
    evaluateBudget: ({ policy, taskKind, estimatedCostUsd, isManualOnDemand, nowMs: evalNow }) => {
      const useActiveTurnDefaultPolicy =
        (taskKind === "memcell_distill" || (taskKind === "idle_consolidation" && isManualOnDemand === true)) &&
        !backgroundCognitionBudgetStore.hasCustomPolicy() &&
        policy.enabled === true &&
        !policy.paused;
      const decision = backgroundCognitionBudgetStore.evaluateBudgetGate({
        taskKind,
        estimatedCostUsd,
        isManualOnDemand: isManualOnDemand === true,
        nowMs: evalNow,
        ...(useActiveTurnDefaultPolicy ? { policyOverride: policy } : {}),
      });
      return decision.allowed
        ? { allowed: true }
        : {
            allowed: false,
            status: decision.status === "skipped_paused" ? "skipped_paused" : "skipped_budget_inquiry",
            reason: decision.reason,
          };
    },
    onSpendRecorded: ({ requestId, taskKind, costUsd, billingSource, spaceId, compartmentId, nowMs: recNow }) => {
      backgroundCognitionBudgetStore.recordSpend({
        requestId,
        taskKind,
        costUsd,
        billingSource,
        spaceId,
        compartmentId,
        nowMs: recNow,
      });
    },
    nowMs,
  });

  return {
    backgroundCognitionBudgetStore,
    backgroundCognitionPort,
    close() {
      backgroundCognitionBudgetStore.abortAllForForegroundActivity("daemon_shutdown");
      backgroundCognitionBudgetStore.close();
      detachShred();
    },
  };
}

const proactiveTriggersByDaemonStore = new WeakMap<DaemonStore, ProactiveTriggerService>();

/** Registers `createProactiveTriggerShredParticipant` onto the default shred registry in a multi-daemon-safe manner. */
export function attachProactiveTriggerServiceForShred(
  store: DaemonStore,
  service: ProactiveTriggerService,
): () => void {
  proactiveTriggersByDaemonStore.set(store, service);
  const template = createProactiveTriggerShredParticipant(service);
  getDefaultShredParticipantRegistry().register(
    {
      id: template.id,
      priority: template.priority,
      phase: template.phase,
      purge(ctx) {
        const attached = proactiveTriggersByDaemonStore.get(ctx.store);
        return attached ? createProactiveTriggerShredParticipant(attached).purge(ctx) : undefined;
      },
    },
    { replace: true },
  );
  return () => {
    if (proactiveTriggersByDaemonStore.get(store) === service) {
      proactiveTriggersByDaemonStore.delete(store);
    }
  };
}

export { attachFederationServiceForShred, createFederationShredParticipant } from "./services/federation-service.ts";

export function attachDaemonWsUpgrade(
  server: http.Server,
  wsHub: WsHub,
  nodeHub?: PrimaryNodeHub,
  sharedSpaceHub?: SharedSpaceHub,
): void {
  server.on("upgrade", (req, socket, head) => {
    const rawUrl = req.url ?? "/";
    if (sharedSpaceHub && (rawUrl === "/ws/shared" || rawUrl.startsWith("/ws/shared?"))) {
      sharedSpaceHub.handleUpgrade(req, socket, head);
      return;
    }
    if (nodeHub && (rawUrl === "/ws/nodes" || rawUrl.startsWith("/ws/nodes?"))) {
      nodeHub.handleUpgrade(req, socket, head);
      return;
    }
    wsHub.handleUpgrade(req, socket, head);
  });
}
