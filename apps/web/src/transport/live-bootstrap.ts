import type { ConversationTurnsResponse } from "@silan/contracts";
import type { ThreadStateLedger } from "../state/index.ts";
import type { FiberRevokeProposalMeta, WorkbenchState } from "../workbench/types.ts";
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
import { deriveFiberApprovalHorizon } from "./live-actions.ts";
import { DaemonApiError } from "./types.ts";

export interface LiveBootstrapHost {
  readonly client: SilanDaemonClient;
  readonly ledger: ThreadStateLedger;
  readonly getState: () => WorkbenchState;
  readonly replaceState: (next: WorkbenchState) => void;
  readonly patch: (next: Partial<WorkbenchState>) => void;
}

async function hydrateSuspendedFibersFromTurns(
  host: LiveBootstrapHost,
  spaceId: string,
  conversationId: string,
  turnsResp: ConversationTurnsResponse,
): Promise<{
  revokeProposals: Record<string, FiberRevokeProposalMeta>;
  snapshotFlags: Record<string, boolean>;
}> {
  const fiberIds = new Set<string>();
  for (const run of turnsResp.runs ?? []) {
    if (run.runStatus === "suspended" && run.suspendedFiberId) {
      fiberIds.add(run.suspendedFiberId);
    }
  }
  if (turnsResp.recovery?.suspendedFiberId) {
    fiberIds.add(turnsResp.recovery.suspendedFiberId);
  }
  for (const turn of turnsResp.turns) {
    if (turn.recovery?.suspendedFiberId) {
      fiberIds.add(turn.recovery.suspendedFiberId);
    }
  }

  const revokeProposals: Record<string, FiberRevokeProposalMeta> = {};
  const snapshotFlags: Record<string, boolean> = {};
  for (const fiberId of fiberIds) {
    try {
      const { fiber } = await host.client.getS2Fiber(spaceId, fiberId);
      if (fiber.status !== "suspended") continue;
      snapshotFlags[fiber.fiberId] = Boolean(fiber.hasResumeSnapshot);
      if (fiber.grantRevokeProposal) {
        revokeProposals[fiber.fiberId] = {
          grantId: fiber.grantRevokeProposal.grantId,
          canonicalMountRoot: fiber.grantRevokeProposal.canonicalMountRoot,
          term: fiber.grantRevokeProposal.term,
          proposalDigestSha256: fiber.grantRevokeProposal.proposalDigestSha256,
        };
      }
      host.ledger.registerApprovalCard(
        spaceId,
        fiber.conversationId ?? conversationId,
        {
          fiberId: fiber.fiberId,
          kind: fiber.kind,
          summary: fiber.summary,
          approvalHorizon: deriveFiberApprovalHorizon(fiber),
          ...(fiber.targetMountRoot ? { targetMountRoot: fiber.targetMountRoot } : {}),
          ...(fiber.batchId ? { batchId: fiber.batchId } : {}),
          ...(fiber.grantProposal ? { grantProposal: fiber.grantProposal } : {}),
          ...(fiber.allowInPlaceTermOverride ? { allowInPlaceTermOverride: true } : {}),
          ...(fiber.allowedTermOverridePresets && fiber.allowedTermOverridePresets.length > 0
            ? { allowedTermOverridePresets: [...fiber.allowedTermOverridePresets] }
            : {}),
          ...(fiber.entrustmentScopeCandidate ? { entrustmentScopeCandidate: fiber.entrustmentScopeCandidate } : {}),
        },
        Date.now(),
      );
    } catch (err) {
      if (err instanceof DaemonApiError && err.shredded410) {
        host.ledger.reconcileShredded410(err.shredded410, { spaceId });
        break;
      }
    }
  }
  return { revokeProposals, snapshotFlags };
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
    accent: current.accent,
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
  const fiberRevokeProposals: Record<string, FiberRevokeProposalMeta> = {};
  const fiberSnapshotFlags: Record<string, boolean> = {};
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
      const hydrated = await hydrateSuspendedFibersFromTurns(host, activeSpaceId, conv.conversationId, turnsResp);
      Object.assign(fiberRevokeProposals, hydrated.revokeProposals);
      Object.assign(fiberSnapshotFlags, hydrated.snapshotFlags);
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
        fiberRevokeProposals,
        fiberSnapshotFlags,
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
    const fiberRevokeProposals: Record<string, FiberRevokeProposalMeta> = {
      ...(host.getState().fiberRevokeProposals ?? {}),
    };
    const fiberSnapshotFlags: Record<string, boolean> = {
      ...(host.getState().fiberSnapshotFlags ?? {}),
    };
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
        const hydrated = await hydrateSuspendedFibersFromTurns(host, spaceId, conv.conversationId, turnsResp);
        Object.assign(fiberRevokeProposals, hydrated.revokeProposals);
        Object.assign(fiberSnapshotFlags, hydrated.snapshotFlags);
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
    const curState = host.getState();
    const otherThreads = curState.threads.filter((t) => t.spaceId !== spaceId);
    const rightTabs = buildLiveRightTabs(snap.notes, mappedFiles.length > 0);
    host.replaceState(
      projectLedgerIntoWorkbenchState(
        {
          ...curState,
          threads: [...spaceThreads, ...otherThreads],
          activeThreadId: spaceThreads[0]?.id ?? curState.activeThreadId,
          notes: nextNotes,
          files: mappedFiles,
          selectedFileId: mappedFiles[0]?.id ?? null,
          grants: mapDaemonGrants(grantsRes?.grants ?? []),
          rightTabs,
          activeRightTabId: rightTabs[0]?.id ?? null,
          rightTabMruOrder: rightTabs.map((t) => t.id),
          fiberRevokeProposals,
          fiberSnapshotFlags,
        },
        host.ledger.getSnapshot(),
      ),
    );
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
    const hydrated = await hydrateSuspendedFibersFromTurns(host, spaceId, conversationId, turnsResp);
    if (
      Object.keys(hydrated.revokeProposals).length > 0 ||
      Object.keys(hydrated.snapshotFlags).length > 0
    ) {
      const cur = host.getState();
      host.replaceState(
        projectLedgerIntoWorkbenchState(
          {
            ...cur,
            fiberRevokeProposals: { ...(cur.fiberRevokeProposals ?? {}), ...hydrated.revokeProposals },
            fiberSnapshotFlags: { ...(cur.fiberSnapshotFlags ?? {}), ...hydrated.snapshotFlags },
          },
          host.ledger.getSnapshot(),
        ),
      );
    }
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

export async function refreshSpacesFromDaemon(host: LiveBootstrapHost): Promise<void> {
  if (host.getState().connectionMode !== "live") return;
  const principal = host.getState().sessionPrincipal ?? "本机用户";
  const [spacesRes, sharedRes] = await Promise.all([
    host.client.listSpaces(true),
    host.client
      .sendJson<{
        sharedSpaces: ReadonlyArray<{
          spaceId: string;
          status: string;
          members: ReadonlyArray<{ pubId: string; displayName: string; role: string; status: string }>;
        }>;
      }>("GET", "/api/shared-spaces")
      .catch(() => null),
  ]);
  const sharedById = new Map((sharedRes?.sharedSpaces ?? []).map((s) => [s.spaceId, s]));
  const shredded = new Set(host.ledger.getSnapshot().shreddedSpaceIds);
  const mapped = spacesRes.spaces
    .filter((sp) => !shredded.has(sp.id))
    .map((sp) => {
      const shared = sharedById.get(sp.id);
      const isShared = sp.spaceKind === "shared" || (shared !== undefined && shared.status !== "tombstoned");
      const activeMembers = shared
        ? shared.members
            .filter((m) => m.status === "active")
            .map((m) => ({
              id: m.pubId,
              displayName: m.displayName,
              initial: m.displayName.slice(0, 1) || "协",
              roleLabel: m.role === "host" ? "创建者" : "协作者",
              online: true,
            }))
        : [
            {
              id: "u_owner",
              displayName: principal,
              initial: principal.slice(0, 1) || "我",
              roleLabel: "空间所有者",
              online: true,
            },
          ];
      return {
        id: sp.id,
        name: sp.name,
        description: sp.description ?? (isShared ? "3–5 人共享交付空间" : "本机个人隔离空间"),
        compartmentId: sp.compartmentId,
        kind: (isShared ? "shared" : "personal") as "personal" | "shared",
        pinned: true,
        archived: sp.status !== "active",
        mountedFolders: sp.mountedFolders,
        members: activeMembers,
        isolationBoundaryNote: isShared
          ? "仅共享约定交付物，你的个人记忆与私密信息默认隔离。"
          : "本机私人空间，资料仅保存在你的设备内。",
      };
    });
  const cur = host.getState();
  const nextActiveSpaceId = mapped.some((s) => s.id === cur.activeSpaceId)
    ? cur.activeSpaceId
    : (mapped[0]?.id ?? "");
  host.patch({ spaces: mapped, activeSpaceId: nextActiveSpaceId });
}

export async function createPersonalSpaceViaHost(
  host: LiveBootstrapHost,
  input: { name: string; description?: string },
): Promise<boolean> {
  const trimmed = input.name.trim();
  if (!trimmed) return false;
  const cur = host.getState();
  if (cur.connectionMode === "live") {
    await host.client.createSpace({
      name: trimmed,
      description: input.description?.trim() || undefined,
    });
    await refreshSpacesFromDaemon(host);
    return true;
  }
  const id = `sp_personal_${Date.now()}`;
  const principal = cur.sessionPrincipal ?? "本机用户";
  host.patch({
    spaces: [
      {
        id,
        name: trimmed,
        description: input.description?.trim() || "本机个人隔离空间",
        compartmentId: `cmp_${id}`,
        kind: "personal",
        pinned: true,
        mountedFolders: [],
        members: [
          {
            id: "u_owner",
            displayName: principal,
            initial: principal.slice(0, 1) || "我",
            roleLabel: "仅本机可见",
            online: true,
          },
        ],
        isolationBoundaryNote: "本机私人空间，不向任何外部协作者同步。",
      },
      ...cur.spaces,
    ],
  });
  return true;
}
