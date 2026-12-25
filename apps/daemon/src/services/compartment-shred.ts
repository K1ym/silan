import fs from "node:fs";
import path from "node:path";
import type { CognitiveRuntime } from "../../../../packages/cognition/src/index.ts";
import type { HoldShredState, Microkernel } from "../../../../packages/kernel/src/index.ts";
import type { MemoryProjectionStore } from "../../../../packages/memory/src/index.ts";
import type { WebClipperPort } from "../../../../packages/ports/src/clipper/index.ts";
import {
  assertArtifactsDirIntegrity,
  assertSafeArtifactSegment,
  purgeCompartmentArtifactsChecked,
} from "../../../../packages/ports/src/effects/index.ts";
import { assertPreimageDirIntegrity, purgeCompartmentPreimagesChecked } from "../../../../packages/ports/src/fs/index.ts";
import type { ImeEventInbox } from "../../../../packages/ports/src/ime/index.ts";
import { secureDeleteFile, type CredentialVault, type KekManager } from "../../../../packages/secrets/src/index.ts";
import { abortCollaborationsForTarget } from "../runtime/collaboration-bootstrap.ts";
import { abortS2RunsForTarget, purgeBotOwnedSpaceS2Artifacts } from "../s2/saga-backend.ts";
import { buildPendingChildrenShredOutcome, cascadeShredChildIsolatedRuns } from "../runtime/isolated-cascade.ts";
import type { CognitionPurgeCounters } from "../routes/helpers.ts";
import { resolveCognitionQueries } from "../stores/cognition-queries.ts";
import { inspectRing0CompartmentRecords } from "../stores/ring0-inspect.ts";
import { collectBotShredTargets, inspectRing0RecordsByIds } from "./shred-bot-records.ts";
import {
  collectPrePurgeSourceSnapshot,
  createBuiltinCrossSpaceShredParticipants,
  getDefaultShredParticipantRegistry,
  ShredParticipantRegistry,
  type ShredParticipant,
  type ShredParticipantContext,
} from "./shred-participants.ts";
import { purgeDaemonCompartmentData } from "../stores/shred-purge.ts";
import type { DaemonStore } from "../stores/daemon-store.ts";
import type { SharedSpaceStore } from "../stores/shared-spaces.ts";
import type { ActiveCollaborationAbort, ActiveS2RunAbort, UnifiedCompartmentShredOutcome } from "../types.ts";

export interface ExecuteCompartmentShredParams {
  kernel: Microkernel;
  kekManager: KekManager;
  vault: CredentialVault;
  store: DaemonStore;
  memoryStore: MemoryProjectionStore;
  cognitiveRuntime: CognitiveRuntime;
  sharedSpaces?: SharedSpaceStore;
  imeInbox?: ImeEventInbox;
  clipperPort?: WebClipperPort;
  purgeCountersRef: CognitionPurgeCounters;
  compartmentId: string;
  activeIsolatedRunAborts?: Map<string, AbortController>;
  activeCollaborationAborts?: Map<string, ActiveCollaborationAbort>;
  activeS2RunAborts?: Map<string, ActiveS2RunAbort>;
  onTeardownSpace?: (spaceId: string) => void;
  shredParticipants?: ShredParticipantRegistry | readonly ShredParticipant[];
}

/**
 * Multi-DB staged compartment crypto-shredding with durable pre-shred recovery intent across ALL stores in dataDir:
 *  0. Persist `pending_shred_compartments` intent BEFORE the first irreversible Ring-0 shred call (closes crash window)
 *  1. Ring-0 Microkernel records + KEK destruction (preserving KEK and upper-layer space data if ANY legal hold survives per B08)
 *  2. Hardened pre-image snapshots (`R3-NB-1`) & full space vault credential metadata + `.sec` purge (`R3-NB-2`)
 *  3. Ring-1.5 cognition.sqlite (Memory + FTS5 + Synthesis + Tensions + Notes/FTS5 + Commitments + MarginNotes + DeliberationSearch + PreferenceSamples + PlanRuns/Steps + CapabilityCells + shred tombstone + WAL TRUNCATE + VACUUM)
 *  4. IME inbox (`ime.sqlite`) + WebClipper (`clipper.sqlite`) + WAL TRUNCATE + VACUUM
 *  5. DaemonStore daemon.sqlite (mandates, deliberations, commitments, chat_turns, daemon_events, tombstoned space row, shred tombstone + WAL TRUNCATE + VACUUM; clears pending_shred ONLY after every stage passes)
 *  6. In-memory CognitiveRuntime pending evidence for the owning Space
 */
export function executeCompartmentShred(params: ExecuteCompartmentShredParams): UnifiedCompartmentShredOutcome {
  const {
    kernel,
    kekManager,
    vault,
    store,
    memoryStore,
    cognitiveRuntime,
    imeInbox,
    clipperPort,
    purgeCountersRef,
    compartmentId,
    activeIsolatedRunAborts,
    activeCollaborationAborts,
    activeS2RunAborts,
    onTeardownSpace,
  } = params;

  const owningSpace = store.getSpaceByCompartment(compartmentId);
  const owningBot = owningSpace ? undefined : store.bots.getBotByCompartment(compartmentId);
  const deliberationIds = owningSpace ? store.listDeliberations(owningSpace.id).map((d) => d.id) : [];
  const dataDir = path.dirname(kernel.dbPath);
  const preimageDir = path.join(dataDir, "preimages");
  abortCollaborationsForTarget(
    activeCollaborationAborts,
    { spaceId: owningSpace?.id, botId: owningBot?.id },
    "CompartmentShredded",
  );
  abortS2RunsForTarget(
    activeS2RunAborts,
    { spaceId: owningSpace?.id, botId: owningBot?.id },
    "CompartmentShredded",
  );
  if (owningSpace) onTeardownSpace?.(owningSpace.id);
  assertPreimageDirIntegrity(preimageDir);
  assertArtifactsDirIntegrity(dataDir, compartmentId);
  vault.assertPurgeReady();

  // P0-3 + RT-E3-B1/QA-E3-B2: Cascade shred all child clean-room runs (`cmp_isolated_*`), including
  // `isolated_rubric_review` runs referenced by impacted Playbook V2 runs, BEFORE any destructive purge!
  const playbookIsoRunIds = resolveCognitionQueries({ memoryStore }).listImpactedPlaybookIsolatedRunIds(
    compartmentId,
    { botId: owningBot?.id },
  );
  const childCascade = cascadeShredChildIsolatedRuns(
    { kernel, kekManager, store, activeIsolatedRunAborts },
    compartmentId,
    owningSpace?.id ?? null,
    playbookIsoRunIds,
  );
  if (childCascade.pendingChildren.length > 0) {
    return buildPendingChildrenShredOutcome(childCascade);
  }

  const ring0Records = inspectRing0CompartmentRecords(kernel.dbPath, compartmentId);
  const botTargets = owningBot
    ? collectBotShredTargets({ kernelDbPath: kernel.dbPath, store, memoryStore, compartmentId, botId: owningBot.id })
    : { extraEntityIds: [] as string[], externalRecords: [] };
  const holdCountById = new Map<string, number>();
  const recordCompartmentById = new Map<string, string>();
  for (const r of ring0Records) {
    holdCountById.set(r.id, r.activeHolds);
    recordCompartmentById.set(r.id, compartmentId);
  }
  for (const r of botTargets.externalRecords) {
    holdCountById.set(r.id, r.activeHolds);
    recordCompartmentById.set(r.id, r.compartment);
  }

  const trackedIds = store.listCompartmentRecords(compartmentId);
  const externalRecordIds = botTargets.externalRecords.map((r) => r.id);
  const allRecordIds = [...new Set<string>([...ring0Records.map((r) => r.id), ...trackedIds, ...externalRecordIds])];

  const heldTargets: string[] = [];
  const shreddableTargets: string[] = [];
  for (const rid of allRecordIds) {
    const recCmp = recordCompartmentById.get(rid) ?? compartmentId;
    const curState = kernel.getHoldShredState(rid);
    if (!curState || curState === "Shredded") {
      store.removeCompartmentRecord(compartmentId, rid);
      if (recCmp !== compartmentId) store.removeCompartmentRecord(recCmp, rid);
      continue;
    }
    if ((holdCountById.get(rid) ?? 0) > 0) heldTargets.push(rid);
    else shreddableTargets.push(rid);
  }

  const shreddedRecordIds: string[] = [];
  const pendingHoldRecordIds: string[] = [];

  // Persist durable shred intent BEFORE the first irreversible Ring-0 shredRecord() call
  // so crash recovery on reboot always finishes staged multi-DB erasure.
  store.markPendingShredCompartment(compartmentId, owningSpace?.id ?? null, [...heldTargets, ...shreddableTargets]);

  const applyShredTarget = (rid: string, skipVacuum: boolean) => {
    const recCmp = recordCompartmentById.get(rid) ?? compartmentId;
    const res = kernel.shredRecord(rid, { skipVacuum });
    if (res.state === "Shredded") {
      shreddedRecordIds.push(rid);
      store.removeCompartmentRecord(compartmentId, rid);
      if (recCmp !== compartmentId) store.removeCompartmentRecord(recCmp, rid);
    } else {
      pendingHoldRecordIds.push(rid);
      store.trackCompartmentRecord(recCmp, rid);
    }
  };
  for (const rid of heldTargets) applyShredTarget(rid, true);
  for (let i = 0; i < shreddableTargets.length; i++) {
    applyShredTarget(shreddableTargets[i], i !== shreddableTargets.length - 1);
  }

  // Re-verify Ring-0 directly: preserve compartment KEK if ANY own or botInSpace held/pending record survives (B08).
  const survivingById = new Map<string, { id: string; holdShredState: HoldShredState; activeHolds: number }>();
  for (const r of inspectRing0CompartmentRecords(kernel.dbPath, compartmentId)) {
    if (r.holdShredState !== "Shredded") survivingById.set(r.id, r);
  }
  for (const r of inspectRing0RecordsByIds(kernel.dbPath, externalRecordIds)) {
    if (r.holdShredState !== "Shredded") survivingById.set(r.id, r);
  }
  const surviving = [...survivingById.values()];
  for (const s of surviving) {
    if (!pendingHoldRecordIds.includes(s.id)) pendingHoldRecordIds.push(s.id);
  }

  let pendingShredRecorded = false;
  let kekDestroyed = false;
  let purgedPreimageFiles = 0;
  let tamperedPreimageAlerts: Array<{ fileName: string; observedMode: number; action: string }> = [];
  let revokedSpaceSecrets = 0;
  let purgedSpaceSecretRows = 0;
  let tamperedSecretFiles: string[] = [];
  let purgedMemoryEntries = 0;
  let purgedFtsRows = 0;
  let purgedSuppressions = 0;
  let invalidatedConversationIds: string[] = [];
  let purgedSynthesisRows = 0;
  let purgedTensionCards = 0;
  let purgedNotes = 0;
  let purgedNoteBlocks = 0;
  let purgedLedgerCommitments = 0;
  let purgedMarginNotes = 0;
  let purgedDeliberationDocs = 0;
  let purgedPreferenceSampleSets = 0;
  let purgedPlanRuns = 0;
  let purgedPlanSteps = 0;
  let purgedCapabilityCells = 0;
  let purgedWorkspaceGrants = 0;
  let purgedWorkspaceGrantIds: string[] = [];
  let purgedImeEvents = 0;
  let purgedImeCommitments = 0;
  let purgedClippedSources = 0;
  let purgedDaemonMandates = 0;
  let purgedDaemonDeliberations = 0;
  let purgedDaemonCommitments = 0;
  let purgedDaemonChatTurns = 0;
  let purgedDaemonEvents = 0;
  let purgedPendingEvidence = 0;
  let purgedAttemptRows = 0;
  let purgedHandoffFiles = 0;
  let strippedMcpMemoryClients = 0;
  let revokedMcpMemoryClients = 0;

  if (surviving.length > 0) {
    store.markPendingShredCompartment(compartmentId, owningSpace?.id ?? null, pendingHoldRecordIds);
    pendingShredRecorded = true;
  } else {
    store.markPendingShredCompartment(compartmentId, owningSpace?.id ?? null, []);

    const lastAlreadyShreddedId =
      shreddableTargets.length === 0
        ? (ring0Records[ring0Records.length - 1]?.id ??
          botTargets.externalRecords[botTargets.externalRecords.length - 1]?.id ??
          null)
        : null;
    if (lastAlreadyShreddedId) {
      kernel.shredRecord(lastAlreadyShreddedId, { skipVacuum: false });
    }

    kekDestroyed = kekManager.deleteCompartmentKek(compartmentId, kernel);
    store.clearCompartmentRecords(compartmentId);

    const stageErrors: unknown[] = [];

    const effectiveParticipants = new ShredParticipantRegistry();
    for (const builtin of createBuiltinCrossSpaceShredParticipants()) {
      effectiveParticipants.register(builtin, { replace: true });
    }
    const externalParticipants =
      params.shredParticipants instanceof ShredParticipantRegistry
        ? params.shredParticipants.list()
        : Array.isArray(params.shredParticipants)
          ? params.shredParticipants
          : getDefaultShredParticipantRegistry().list();
    for (const ext of externalParticipants) {
      effectiveParticipants.register(ext, { replace: true });
    }

    const sourceSnapshot = collectPrePurgeSourceSnapshot({
      cognitionDb: memoryStore.getDatabase(),
      daemonDb: store.getDatabase(),
      compartmentId,
      spaceId: owningSpace?.id ?? null,
      botId: owningBot?.id ?? null,
    });
    const participantCtx: ShredParticipantContext = {
      compartmentId,
      spaceId: owningSpace?.id ?? null,
      botId: owningBot?.id ?? null,
      dataDir,
      kernel,
      store,
      memoryStore,
      sourceSnapshot,
      extraEntityIds: new Set<string>(),
    };

    const preParticipantReport = effectiveParticipants.runAll(participantCtx, { phase: "pre_store_purge" });
    for (const errItem of preParticipantReport.errors) {
      stageErrors.push(errItem.error);
    }

    try {
      const preRes = purgeCompartmentPreimagesChecked(preimageDir, compartmentId);
      purgedPreimageFiles = preRes.purgedCount;
      tamperedPreimageAlerts = preRes.tamperedFiles.map((a) => ({
        fileName: a.fileName,
        observedMode: a.observedMode,
        action: a.action,
      }));
    } catch (err) {
      stageErrors.push(err);
    }
    let purgedS2EntityIds: string[] = [];
    try {
      purgeCompartmentArtifactsChecked(dataDir, compartmentId);
      if (owningBot) {
        const s2Purge = purgeBotOwnedSpaceS2Artifacts({
          dataDir,
          kernel,
          store,
          botId: owningBot.id,
          botCompartmentId: compartmentId,
        });
        purgedS2EntityIds = s2Purge.purgedEntityIds;
      }
    } catch (err) {
      stageErrors.push(err);
    }

    if (owningSpace) {
      try {
        const vaultPurge = vault.purgeSpaceCredentials(owningSpace.id);
        revokedSpaceSecrets = vaultPurge.revokedCount;
        purgedSpaceSecretRows = vaultPurge.purgedMetadataRows;
        tamperedSecretFiles = vaultPurge.tamperedSecretFiles;
      } catch (err) {
        stageErrors.push(err);
      }
    }

    purgeCountersRef.synthesisRows = 0;
    purgeCountersRef.tensionCards = 0;
    purgeCountersRef.notes = 0;
    purgeCountersRef.noteBlocks = 0;
    purgeCountersRef.ledgerCommitments = 0;
    purgeCountersRef.marginNotes = 0;
    purgeCountersRef.deliberationDocs = 0;
    purgeCountersRef.preferenceSampleSets = 0;
    purgeCountersRef.planRuns = 0;
    purgeCountersRef.planSteps = 0;
    purgeCountersRef.capabilityCells = 0;
    purgeCountersRef.workspaceGrants = 0;
    purgeCountersRef.workspaceGrantIds = [];
    purgeCountersRef.playbookEntityIds = [];
    try {
      const memPurge = memoryStore.purgeCompartmentProjection(compartmentId, { botId: owningBot?.id });
      purgedMemoryEntries = memPurge.deletedEntries;
      purgedFtsRows = memPurge.deletedFtsRows;
      purgedSuppressions = memPurge.deletedSuppressions;
      invalidatedConversationIds = memPurge.invalidatedConversationIds;
      purgedSynthesisRows = purgeCountersRef.synthesisRows;
      purgedTensionCards = purgeCountersRef.tensionCards;
      purgedNotes = purgeCountersRef.notes;
      purgedNoteBlocks = purgeCountersRef.noteBlocks;
      purgedLedgerCommitments = purgeCountersRef.ledgerCommitments;
      purgedMarginNotes = purgeCountersRef.marginNotes;
      purgedDeliberationDocs = purgeCountersRef.deliberationDocs;
      purgedPreferenceSampleSets = purgeCountersRef.preferenceSampleSets;
      purgedPlanRuns = purgeCountersRef.planRuns;
      purgedPlanSteps = purgeCountersRef.planSteps;
      purgedCapabilityCells = purgeCountersRef.capabilityCells;
      purgedWorkspaceGrants = purgeCountersRef.workspaceGrants ?? 0;
      purgedWorkspaceGrantIds = [...(purgeCountersRef.workspaceGrantIds ?? [])];
    } catch (err) {
      stageErrors.push(err);
    }

    if (imeInbox) {
      try {
        const imePurge = imeInbox.purgeCompartmentEvents(compartmentId, { spaceId: owningSpace?.id ?? null });
        purgedImeEvents = imePurge.deletedEvents;
        purgedImeCommitments = imePurge.deletedCommitments;
      } catch (err) {
        stageErrors.push(err);
      }
    }
    if (clipperPort) {
      try {
        purgedClippedSources = clipperPort.purgeCompartmentSources(compartmentId);
      } catch (err) {
        stageErrors.push(err);
      }
    }

    const extraAttemptEntityIds: string[] = [];
    try {
      if (owningSpace) {
        const mcpStrip = store.mcpMemory.stripSpaceOnForget(owningSpace.id);
        strippedMcpMemoryClients = mcpStrip.updatedClients;
        revokedMcpMemoryClients = mcpStrip.autoRevokedClients;
      }
      const attemptPurge = store.attempts.purgeByCompartment(compartmentId, owningSpace?.id ?? null, owningBot?.id ?? null);
      purgedAttemptRows = attemptPurge.attemptIds.length;
      extraAttemptEntityIds.push(...attemptPurge.attemptIds);
      for (const art of attemptPurge.handoffArtifacts) {
        extraAttemptEntityIds.push(art.handoffArtifactId);
        assertSafeArtifactSegment(art.handoffArtifactId, "ArtifactId");
        const candidateCmps = new Set<string>([compartmentId, ...art.sourceCompartmentIds]);
        for (const cmp of candidateCmps) {
          assertSafeArtifactSegment(cmp, "CompartmentId");
          assertArtifactsDirIntegrity(dataDir, cmp);
          const hDir = path.join(path.resolve(dataDir), "artifacts", cmp, "handoffs");
          let hDirStat: fs.Stats;
          try {
            hDirStat = fs.lstatSync(hDir);
          } catch (err) {
            if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
            throw err;
          }
          if (hDirStat.isSymbolicLink() || !hDirStat.isDirectory()) {
            throw new Error("InsecureArtifactsDir: handoffs directory is a symlink or non-directory");
          }
          for (const fname of [`${art.handoffArtifactId}.enc.json`, `handoff_${art.handoffArtifactId}.enc.json`]) {
            const fp = path.join(hDir, fname);
            let st: fs.Stats;
            try {
              st = fs.lstatSync(fp);
            } catch (err) {
              if ((err as NodeJS.ErrnoException).code === "ENOENT") continue;
              throw err;
            }
            if (st.isSymbolicLink()) {
              fs.unlinkSync(fp);
            } else if (st.isFile() && st.nlink === 1) {
              if (process.platform !== "win32" && (st.mode & 0o077) !== 0) fs.chmodSync(fp, 0o600);
              secureDeleteFile(fp);
              purgedHandoffFiles += 1;
            } else {
              fs.unlinkSync(fp);
            }
          }
        }
      }
    } catch (err) {
      stageErrors.push(err);
    }

    try {
      params.sharedSpaces?.purgeDaemonData(compartmentId, { spaceId: owningSpace?.id });
    } catch (err) {
      stageErrors.push(err);
    }

    const postParticipantReport = effectiveParticipants.runAll(participantCtx, { phase: "post_store_purge" });
    for (const errItem of postParticipantReport.errors) {
      stageErrors.push(errItem.error);
    }

    const derivedSourceIds = new Set<string>([
      ...sourceSnapshot.sourceMemoryIds,
      ...sourceSnapshot.sourceNoteIds,
      ...sourceSnapshot.derivedMemoryIds,
    ]);

    try {
      const daemonPurge = purgeDaemonCompartmentData(store.getDatabase(), compartmentId, owningSpace?.id ?? null, {
        extraEntityIds: [
          ...botTargets.extraEntityIds,
          ...purgedS2EntityIds,
          ...extraAttemptEntityIds,
          ...purgedWorkspaceGrantIds,
          ...(purgeCountersRef.playbookEntityIds ?? []),
          ...participantCtx.extraEntityIds,
        ],
        derivedConversationIds: sourceSnapshot.derivedConversationIds,
        derivedSourceIds,
        derivedTurnIds: sourceSnapshot.derivedTurnIds,
      });
      purgedDaemonMandates = daemonPurge.deletedMandates;
      purgedDaemonDeliberations = daemonPurge.deletedDeliberations;
      purgedDaemonCommitments = daemonPurge.deletedCommitments + purgedLedgerCommitments;
      purgedDaemonChatTurns = daemonPurge.deletedChatTurns;
      purgedDaemonEvents = daemonPurge.deletedEvents;
    } catch (err) {
      stageErrors.push(err);
    }

    purgedPendingEvidence = owningSpace ? cognitiveRuntime.purgeSpaceState(owningSpace.id, deliberationIds) : 0;

    if (stageErrors.length > 0) {
      throw stageErrors[0];
    }

    store.clearPendingShredCompartment(compartmentId);
  }

  return {
    status: surviving.length > 0 ? "ShredPending" : "Shredded",
    ...(childCascade.shreddedChildRunIds.length > 0 ? { shreddedChildRunIds: childCascade.shreddedChildRunIds } : {}),
    shreddedRecordIds,
    pendingHoldRecordIds,
    pendingShredRecorded,
    kekDestroyed,
    purgedMemoryEntries,
    purgedFtsRows,
    purgedSuppressions,
    invalidatedConversationIds,
    purgedSynthesisRows,
    purgedTensionCards,
    purgedNotes,
    purgedNoteBlocks,
    purgedLedgerCommitments,
    purgedMarginNotes,
    purgedDeliberationDocs,
    purgedPreferenceSampleSets,
    purgedPlanRuns,
    purgedPlanSteps,
    purgedCapabilityCells,
    ...(purgedWorkspaceGrants > 0 ? { purgedWorkspaceGrants } : {}),
    purgedImeEvents,
    purgedImeCommitments,
    purgedClippedSources,
    purgedDaemonMandates,
    purgedDaemonDeliberations,
    purgedDaemonCommitments,
    purgedDaemonChatTurns,
    purgedDaemonEvents,
    purgedPendingEvidence,
    purgedPreimageFiles,
    tamperedPreimageAlerts,
    revokedSpaceSecrets,
    purgedSpaceSecretRows,
    tamperedSecretFiles,
    purgedAttemptRows,
    purgedHandoffFiles,
    strippedMcpMemoryClients,
    revokedMcpMemoryClients,
  };
}
