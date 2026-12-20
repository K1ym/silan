import type http from "node:http";
import path from "node:path";
import {
  CommitmentStore,
  DeliberationSearchStore,
  LivingSynthesisStore,
  MarginNoteStore,
  PlanStore,
  TensionCardStore,
  TrustCellStore,
} from "../../../packages/cognition/src/index.ts";
import type { Microkernel } from "../../../packages/kernel/src/index.ts";
import { MemoryProjectionStore } from "../../../packages/memory/src/index.ts";
import { NoteStore } from "../../../packages/notes/src/index.ts";
import {
  CALDAV_WRITE_PORT_ID,
  EMAIL_SMTP_PORT_ID,
} from "../../../packages/ports/src/index.ts";
import {
  getPatternOnlyLeakFirewall,
  OutboundLeakFirewall,
  OutputRedactor,
  type CredentialVault,
  type PreSendSecretScanner,
} from "../../../packages/secrets/src/index.ts";
import { registerAcpExecutorPort } from "./collaboration-bootstrap.ts";
import type { PrimaryNodeHub } from "./node-hub.ts";
import type { CognitionPurgeCounters } from "./route-helpers.ts";
import { initPreferenceSampleSetsSchema, purgeCompartmentPreferenceSampleSetsInTx } from "./routes-cognition-v03.ts";
import type { DaemonStore } from "./store.ts";
import { DAEMON_PORT_ID, HUMAN_PORT_ID, type DaemonAuthContext } from "./types.ts";
import { registerWaveC2Ports } from "./wavec2-bootstrap.ts";
import type { WsHub } from "./ws-hub.ts";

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
  };
}

export interface DaemonCognitionStores {
  memoryStore: MemoryProjectionStore;
  synthesisStore: LivingSynthesisStore;
  tensionStore: TensionCardStore;
  noteStore: NoteStore;
  commitmentStore: CommitmentStore;
  marginNoteStore: MarginNoteStore;
  deliberationSearchStore: DeliberationSearchStore;
  planStore: PlanStore;
  trustCellStore: TrustCellStore;
  close(): void;
}

export function initializeCognitionStores(params: {
  dataDir: string;
  store: DaemonStore;
  nowMs: () => number;
  purgeCountersRef: CognitionPurgeCounters;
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
  let trustCellStore: TrustCellStore | null = null;

  const memoryStore = new MemoryProjectionStore({
    dbPath: path.join(dataDir, "cognition.sqlite"),
    nowMs,
    onPurgeCompartmentInTx: (cmpId, db) => {
      const owningBot = store.bots.getBotByCompartment(cmpId);
      purgeCountersRef.synthesisRows = synthesisStore?.purgeCompartment(cmpId, { inExistingTx: true }) ?? 0;
      purgeCountersRef.tensionCards = tensionStore?.purgeCompartment(cmpId, { inExistingTx: true }) ?? 0;
      const nRes = noteStore?.purgeCompartmentNotes(cmpId, { inExistingTx: true });
      purgeCountersRef.notes = nRes?.deletedNotes ?? 0;
      purgeCountersRef.noteBlocks = nRes?.deletedBlocks ?? 0;
      const cRes = commitmentStore?.purgeCompartmentCommitments(cmpId, { inExistingTx: true });
      purgeCountersRef.ledgerCommitments = cRes?.deletedCommitments ?? 0;
      const mRes = marginNoteStore?.purgeCompartmentMarginNotes(cmpId, { inExistingTx: true });
      purgeCountersRef.marginNotes = mRes?.deletedMarginNotes ?? 0;
      purgeCountersRef.deliberationDocs = deliberationSearchStore?.purgeCompartment(cmpId, { inExistingTx: true }) ?? 0;
      purgeCountersRef.preferenceSampleSets = purgeCompartmentPreferenceSampleSetsInTx(db, cmpId);
      const pRes = planStore?.purgeCompartment(cmpId, { botId: owningBot?.id, inExistingTx: true });
      purgeCountersRef.planRuns = pRes?.deletedRuns ?? 0;
      purgeCountersRef.planSteps = pRes?.deletedSteps ?? 0;
      purgeCountersRef.capabilityCells = trustCellStore?.purgeCompartment(cmpId, { botId: owningBot?.id, inExistingTx: true }) ?? 0;
      onExtraPurgeInTx?.(cmpId, owningBot?.id);
    },
  });

  const cognitionDb = memoryStore.getDatabase();
  initPreferenceSampleSetsSchema(cognitionDb);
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
  trustCellStore = new TrustCellStore({ db: cognitionDb, nowMs });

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

  return {
    memoryStore,
    synthesisStore,
    tensionStore,
    noteStore,
    commitmentStore,
    marginNoteStore,
    deliberationSearchStore,
    planStore,
    trustCellStore,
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

  const clearAll = () => {
    redactor.clear();
    globalRedactor.clear();
    for (const r of spaceRedactors.values()) r.clear();
    spaceRedactors.clear();
    leakFirewall.clearKnownSecrets();
    globalFirewall.clearKnownSecrets();
    for (const fw of spaceFirewalls.values()) fw.clearKnownSecrets();
    spaceFirewalls.clear();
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

  return {
    redactor,
    leakFirewall,
    syncRedactor,
    getRedactorForAuth,
    getRedactorForSpace,
    getLeakFirewallForAuth,
    getLeakFirewallForSpace,
    clearAll,
  };
}

export function attachDaemonWsUpgrade(server: http.Server, wsHub: WsHub, nodeHub?: PrimaryNodeHub): void {
  server.on("upgrade", (req, socket, head) => {
    const rawUrl = req.url ?? "/";
    if (nodeHub && (rawUrl === "/ws/nodes" || rawUrl.startsWith("/ws/nodes?"))) {
      nodeHub.handleUpgrade(req, socket, head);
      return;
    }
    wsHub.handleUpgrade(req, socket, head);
  });
}
