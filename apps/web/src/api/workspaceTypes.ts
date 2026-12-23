/**
 * Browser-pure v0.4 Workspace Bootstrap & Space Snapshot contract types
 * aligned 1:1 with `packages/contracts/src/v04-workspace-bootstrap.ts`.
 */

import type {
  ConversationSummary,
  DaemonBot,
  DaemonCommitment,
  DaemonDeliberation,
  DaemonEffectSummary,
  DaemonMemoryConflict,
  DaemonMemoryEntry,
  DaemonNote,
  DaemonSecretMetadata,
  DaemonSpace,
  DaemonSpaceBot,
  DaemonWorkstream,
  RuntimeModelSettingsResponse,
  SpendSummaryResponse,
} from "./silanTypes.ts";

export type WorkspaceHealthSummary = {
  ok: boolean;
  status: string;
  version: string;
  chainValid: boolean;
  authorityEpoch: number;
  latestCursor: number;
  detachedRunsEnabled?: boolean;
};

export type WorkspaceSessionSummary = {
  authenticated: true;
  principal: string;
  isHuman: boolean;
  spaceId: string | null;
};

export type WorkspaceSpaceCounts = {
  notes: number;
  deliberations: number;
  mandates: number;
  workstreams: number;
  bots: number;
  openCommitments: number;
  conversations: number;
  unackedDriftAlerts: number;
};

export type WorkspaceSpaceSummary = DaemonSpace & {
  counts: WorkspaceSpaceCounts;
  mountedBotIds: string[];
};

export type WorkspaceBotSummary = DaemonBot & {
  mountedSpaceIds: string[];
};

export type WorkspaceThreadSummary = ConversationSummary & {
  scopeKind: "space" | "bot";
  spaceId: string | null;
  botId: string | null;
};

export type SpaceMountEntrySummary = {
  name: string;
  path: string;
  kind: "file" | "directory" | "other";
  sizeBytes: number | null;
};

export type SpaceMountSnapshot = {
  mountId: string;
  name: string;
  path: string;
  entries: SpaceMountEntrySummary[];
  truncated: boolean;
  error?: string;
};

export type SpaceFilesSnapshot = {
  mountedFolders: string[];
  included: boolean;
  available: boolean;
  multiMount: boolean;
  mounts: SpaceMountSnapshot[];
};

export type SpaceSnapshotCounts = {
  notes: number;
  memories: number;
  deliberations: number;
  mandates: number;
  commitments: number;
  openCommitments: number;
  marginNotes: number;
  workstreams: number;
  unackedDriftAlerts: number;
  spaceBots: number;
  conversations: number;
  secrets: number;
};

export type SpaceSnapshotResponse = {
  cursor: number;
  authorityEpoch: number;
  includeArchived: boolean;
  space: DaemonSpace;
  notes: DaemonNote[];
  files: SpaceFilesSnapshot;
  memories: {
    entries: DaemonMemoryEntry[];
    total: number;
    limit: number;
    offset: number;
    hasMore: boolean;
  };
  synthesis: Record<string, unknown> | null;
  deliberations: DaemonDeliberation[];
  mandates: Record<string, unknown>[];
  commitments: DaemonCommitment[];
  marginNotes: Record<string, unknown>[];
  workstreams: DaemonWorkstream[];
  driftAlerts: Record<string, unknown>[];
  spaceBots: DaemonSpaceBot[];
  conversations: ConversationSummary[];
  secrets: DaemonSecretMetadata[];
  counts: SpaceSnapshotCounts;
};

export type WorkspaceBootstrapCounts = {
  activeSpaces: number;
  archivedSpaces: number;
  activeBots: number;
  archivedBots: number;
  pendingApprovals: number;
  openCommitments: number;
  overdueCommitments: number;
  pendingConflicts: number;
  unackedDriftAlerts: number;
  activeMarginNotes: number;
  activePairedDevices: number;
};

export type WorkspaceBootstrapResponse = {
  generatedAtMs: number;
  includeArchived: boolean;
  cursor: number;
  health: WorkspaceHealthSummary;
  session: WorkspaceSessionSummary;
  counts: WorkspaceBootstrapCounts;
  spaces: WorkspaceSpaceSummary[];
  bots: WorkspaceBotSummary[];
  approvals: { pendingCount: number; items: DaemonEffectSummary[] };
  commitments: {
    openCount: number;
    overdueCount: number;
    dueSoonCount: number;
    items: DaemonCommitment[];
  };
  notifications: {
    pendingConflictCount: number;
    unackedDriftAlertCount: number;
    activeMarginNoteCount: number;
    pendingConflicts: DaemonMemoryConflict[];
    unackedDriftAlerts: Record<string, unknown>[];
  };
  recentThreads: WorkspaceThreadSummary[];
  spend: SpendSummaryResponse;
  modelSettings: RuntimeModelSettingsResponse | null;
  vaultSummary: {
    globalSecretCount: number;
    activeSecrets: DaemonSecretMetadata[];
  };
  activeSpaceSnapshot: SpaceSnapshotResponse | null;
};
