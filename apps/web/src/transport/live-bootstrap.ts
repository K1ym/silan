import type { ConversationTurnsResponse } from "@silan/contracts";
import type { ThreadStateLedger } from "../state/index.ts";
import type { WorkbenchState } from "../workbench/types.ts";
import type { SilanDaemonClient } from "./daemon-client.ts";
import {
  buildLiveRightTabs,
  buildLiveSpaceThreads,
  createEmptyLiveWorkbenchState,
  mapDaemonCommitments,
  mapDaemonDevices,
  mapDaemonFiles,
  mapDaemonGrants,
  mapDaemonNote,
  mapDaemonSpaces,
  mapDaemonSpendSummary,
} from "./daemon-hydration.ts";
import { projectLedgerIntoWorkbenchState } from "./ledger-projection.ts";
import { DaemonApiError } from "./types.ts";

export interface LiveBootstrapHost {
  readonly client: SilanDaemonClient;
  readonly ledger: ThreadStateLedger;
  readonly getState: () => WorkbenchState;
  readonly replaceState: (next: WorkbenchState) => void;
  readonly patch: (next: Partial<WorkbenchState>) => void;
}

/**
 * [B-1] & [B-3] Clean live hydration from daemon bootstrap + space snapshot + turns + grants + privacy audit.
 * Starts from `createEmptyLiveWorkbenchState` so ZERO demo-seed entities ever leak into live mode.
 */
export async function hydrateWorkspaceFromDaemon(
  host: LiveBootstrapHost,
  principal: string,
): Promise<void> {
  const boot = await host.client.getWorkspaceBootstrap({ includeFiles: true });
  host.ledger.applyWsHubFrame({ type: "synced", cursor: boot.cursor }, Date.now());

  const current = host.getState();
  const liveBase = createEmptyLiveWorkbenchState({
    daemonUrl: current.daemonUrl,
    principal,
    theme: current.theme,
    motion: current.motion,
    detachedRunsEnabled: boot.health.detachedRunsEnabled === true,
  });

  const audit = await host.client.getPrivacyAudit().catch(() => null);
  const mappedSpaces = mapDaemonSpaces(boot, principal);
  const devices = mapDaemonDevices(audit);
  const commitments = mapDaemonCommitments(boot);
  const spendSummaryMonthlyLabel = mapDaemonSpendSummary(boot);

  if (mappedSpaces.length === 0) {
    host.replaceState(
      projectLedgerIntoWorkbenchState(
        {
          ...liveBase,
          spaces: [],
          devices,
          commitments,
          spendSummaryMonthlyLabel,
        },
        host.ledger.getSnapshot(),
      ),
    );
    return;
  }

  const activeSpace = mappedSpaces[0]!;
  const activeSpaceId = activeSpace.id;
  const snap = await host.client.getSpaceSnapshot(activeSpaceId, { includeFiles: true });
  const grantsRes = await host.client.listGrants(activeSpaceId, { activeOnly: true }).catch(() => null);

  const turnsByConv: Record<string, ConversationTurnsResponse> = {};
  for (const conv of snap.conversations.slice(0, 6)) {
    host.ledger.registerThread(activeSpaceId, conv.conversationId, {
      compartmentId: activeSpace.compartmentId,
      initialCursor: boot.cursor,
    });
    const turnsResp = await host.client
      .getSpaceTurns(activeSpaceId, {
        conversationId: conv.conversationId,
        includeRunStatus: true,
        includeRecovery: true,
      })
      .catch(() => null);
    if (turnsResp) {
      turnsByConv[conv.conversationId] = turnsResp;
      host.ledger.reconcileConversationTurns(turnsResp, Date.now());
    }
  }

  const mappedNotes: Record<string, WorkbenchState["notes"][string]> = {};
  for (const note of snap.notes) {
    mappedNotes[note.id] = mapDaemonNote(note);
  }
  const mappedFiles = mapDaemonFiles(snap);
  const mappedGrants = mapDaemonGrants(grantsRes?.grants ?? []);
  const liveThreads = buildLiveSpaceThreads({ spaceId: activeSpaceId, snap, turnsByConv });
  for (const th of liveThreads) {
    host.ledger.registerThread(th.spaceId, th.conversationId, {
      compartmentId: activeSpace.compartmentId,
      initialCursor: boot.cursor,
    });
  }
  const rightTabs = buildLiveRightTabs(snap.notes, mappedFiles.length > 0);

  host.replaceState(
    projectLedgerIntoWorkbenchState(
      {
        ...liveBase,
        spaces: mappedSpaces,
        activeSpaceId,
        threads: liveThreads,
        activeThreadId: liveThreads[0]?.id ?? "",
        notes: mappedNotes,
        files: mappedFiles,
        selectedFileId: mappedFiles[0]?.id ?? null,
        grants: mappedGrants,
        rightTabs,
        activeRightTabId: rightTabs[0]?.id ?? null,
        rightTabMruOrder: rightTabs.map((t) => t.id),
        devices,
        commitments,
        spendSummaryMonthlyLabel,
      },
      host.ledger.getSnapshot(),
    ),
  );
}

export async function hydrateSpaceOnDemandFromDaemon(
  host: LiveBootstrapHost,
  spaceId: string,
): Promise<void> {
  if (host.ledger.getSnapshot().shreddedSpaceIds.includes(spaceId)) return;
  try {
    const snap = await host.client.getSpaceSnapshot(spaceId, { includeFiles: true });
    const grantsRes = await host.client.listGrants(spaceId, { activeOnly: true }).catch(() => null);
    const turnsByConv: Record<string, ConversationTurnsResponse> = {};
    const spaceObj = host.getState().spaces.find((s) => s.id === spaceId);
    for (const conv of snap.conversations.slice(0, 6)) {
      host.ledger.registerThread(spaceId, conv.conversationId, {
        compartmentId: spaceObj?.compartmentId ?? null,
        initialCursor: host.ledger.getSnapshot().highWaterCursor,
      });
      const turnsResp = await host.client
        .getSpaceTurns(spaceId, {
          conversationId: conv.conversationId,
          includeRunStatus: true,
          includeRecovery: true,
        })
        .catch(() => null);
      if (turnsResp) {
        turnsByConv[conv.conversationId] = turnsResp;
        host.ledger.reconcileConversationTurns(turnsResp, Date.now());
      }
    }
    const nextNotes = { ...host.getState().notes };
    for (const n of snap.notes) nextNotes[n.id] = mapDaemonNote(n, nextNotes[n.id]);
    const mappedFiles = mapDaemonFiles(snap);
    const spaceThreads = buildLiveSpaceThreads({ spaceId, snap, turnsByConv });
    for (const th of spaceThreads) {
      host.ledger.registerThread(th.spaceId, th.conversationId, {
        compartmentId: spaceObj?.compartmentId ?? null,
        initialCursor: host.ledger.getSnapshot().highWaterCursor,
      });
    }
    const otherThreads = host.getState().threads.filter((t) => t.spaceId !== spaceId);
    const rightTabs = buildLiveRightTabs(snap.notes, mappedFiles.length > 0);
    host.patch({
      threads: [...spaceThreads, ...otherThreads],
      activeThreadId: spaceThreads[0]?.id ?? host.getState().activeThreadId,
      notes: nextNotes,
      files: mappedFiles,
      selectedFileId: mappedFiles[0]?.id ?? null,
      grants: mapDaemonGrants(grantsRes?.grants ?? []),
      rightTabs,
      activeRightTabId: rightTabs[0]?.id ?? null,
      rightTabMruOrder: rightTabs.map((t) => t.id),
    });
  } catch (err) {
    if (err instanceof DaemonApiError && err.shredded410) {
      host.ledger.reconcileShredded410(err.shredded410, { spaceId });
    }
  }
}

export async function refreshThreadTurnsFromDaemon(
  host: LiveBootstrapHost,
  spaceId: string,
  conversationId: string,
): Promise<void> {
  if (host.getState().connectionMode !== "live") return;
  if (host.ledger.getSnapshot().shreddedSpaceIds.includes(spaceId)) return;
  try {
    const turnsResp = await host.client.getSpaceTurns(spaceId, {
      conversationId,
      includeRunStatus: true,
      includeRecovery: true,
    });
    host.ledger.reconcileConversationTurns(turnsResp, Date.now());
  } catch (err) {
    if (err instanceof DaemonApiError && err.shredded410) {
      host.ledger.reconcileShredded410(err.shredded410, { spaceId });
    }
  }
}

export async function refreshNoteFromDaemon(
  host: LiveBootstrapHost,
  spaceId: string,
  noteId: string,
): Promise<void> {
  if (host.getState().connectionMode !== "live") return;
  if (host.ledger.getSnapshot().shreddedSpaceIds.includes(spaceId)) return;
  try {
    const { note } = await host.client.getNote(spaceId, noteId);
    const existing = host.getState().notes[note.id];
    host.patch({
      notes: {
        ...host.getState().notes,
        [note.id]: mapDaemonNote(note, existing, "已实时同步"),
      },
    });
  } catch (err) {
    if (err instanceof DaemonApiError && err.shredded410) {
      host.ledger.reconcileShredded410(err.shredded410, { spaceId });
    }
  }
}

export async function refreshGrantsFromDaemon(
  host: LiveBootstrapHost,
  spaceId: string,
): Promise<void> {
  if (host.getState().connectionMode !== "live") return;
  if (host.getState().activeSpaceId !== spaceId) return;
  if (host.ledger.getSnapshot().shreddedSpaceIds.includes(spaceId)) return;
  try {
    const res = await host.client.listGrants(spaceId, { activeOnly: true });
    if (host.getState().activeSpaceId !== spaceId) return;
    const otherGrants = host.getState().grants.filter((g) => g.spaceId !== spaceId);
    host.patch({ grants: [...otherGrants, ...mapDaemonGrants(res.grants)] });
  } catch (err) {
    if (err instanceof DaemonApiError && err.shredded410) {
      host.ledger.reconcileShredded410(err.shredded410, { spaceId });
    }
  }
}
