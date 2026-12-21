/**
 * Canonical React Query key registry for Silan v0.4 Workspace Plumbing.
 */

export const queryKeys = {
  workspaceBootstrap: ["workspace", "bootstrap"] as const,
  allSpaceSnapshots: ["spaceSnapshot"] as const,
  spaceSnapshot: (spaceId: string) => ["spaceSnapshot", spaceId] as const,
  memories: ["memories"] as const,
  privacyAudit: ["privacyAudit"] as const,
  onboardingProbe: ["onboardingProbe"] as const,
  spend: ["spend"] as const,
  modelSettings: ["modelSettings"] as const,
  effects: ["effects"] as const,
  commitments: ["commitments"] as const,
  threads: ["threads"] as const,
  threadTurns: (threadId: string) => ["threadTurns", threadId] as const,
  secrets: ["secrets"] as const,
  collaboration: (spaceId?: string | null, opts?: { includeArchived?: boolean }) =>
    spaceId
      ? opts !== undefined
        ? (["collaboration", spaceId, { includeArchived: Boolean(opts.includeArchived) }] as const)
        : (["collaboration", spaceId] as const)
      : (["collaboration"] as const),
  // v0.4 Domain Query Keys (strictly lazy / on-demand, prefix-invalidatable)
  spacePlans: (spaceId?: string | null, opts?: { includeArchived?: boolean }) =>
    spaceId
      ? opts !== undefined
        ? (["spacePlans", spaceId, { includeArchived: Boolean(opts.includeArchived) }] as const)
        : (["spacePlans", spaceId] as const)
      : (["spacePlans"] as const),
  planRun: (runId: string) => ["planRun", runId] as const,
  playbooks: ["playbooks"] as const,
  recipeTemplates: ["recipeTemplates"] as const,
  isolatedRuns: (spaceId?: string | null, opts?: { includeArchived?: boolean }) =>
    opts !== undefined
      ? (["v04", "isolatedRuns", spaceId ?? null, { includeArchived: Boolean(opts.includeArchived) }] as const)
      : spaceId
        ? (["v04", "isolatedRuns", spaceId] as const)
        : (["v04", "isolatedRuns"] as const),
  trustCells: (spaceId: string) => ["trustCells", spaceId] as const,
  trustCellEvents: (cellId: string, opts?: { limit?: number }) =>
    opts?.limit !== undefined
      ? (["trustCellEvents", cellId, { limit: opts.limit }] as const)
      : (["trustCellEvents", cellId] as const),
  workstreamDrift: (spaceId?: string | null, workstreamId?: string | null) =>
    spaceId
      ? workstreamId
        ? (["workstreamDrift", spaceId, workstreamId] as const)
        : (["workstreamDrift", spaceId] as const)
      : (["workstreamDrift"] as const),
  connectorAccounts: (spaceId?: string | null) =>
    spaceId ? (["connectorAccounts", spaceId] as const) : (["connectorAccounts"] as const),
  connectorItems: (spaceId: string, accountId: string, opts?: { limit?: number }) =>
    opts?.limit !== undefined
      ? (["connectorItems", spaceId, accountId, { limit: opts.limit }] as const)
      : (["connectorItems", spaceId, accountId] as const),
  connectorDrafts: (spaceId: string, accountId: string) =>
    ["connectorDrafts", spaceId, accountId] as const,
  mcpCatalog: (q?: string, category?: string, registryUrl?: string | null) =>
    q === undefined && category === undefined && registryUrl === undefined
      ? (["v04", "mcpCatalog"] as const)
      : (["v04", "mcpCatalog", { q: q ?? "", category: category ?? "", registryUrl: registryUrl ?? null }] as const),
  mcpConnectors: (spaceId?: string | null, opts?: { includeArchived?: boolean }) =>
    spaceId === undefined && opts === undefined
      ? (["v04", "mcpConnectors"] as const)
      : opts !== undefined
        ? (["v04", "mcpConnectors", spaceId ?? null, { includeArchived: Boolean(opts.includeArchived) }] as const)
        : (["v04", "mcpConnectors", spaceId] as const),
  mcpTools: (connectorId: string, spaceId: string) =>
    ["mcpTools", connectorId, spaceId] as const,
  nodes: (spaceId?: string | null, opts?: { includeRevoked?: boolean }) =>
    spaceId === undefined && opts === undefined
      ? (["v04", "nodes"] as const)
      : opts !== undefined
        ? (["v04", "nodes", spaceId ?? null, { includeRevoked: Boolean(opts.includeRevoked) }] as const)
        : (["v04", "nodes", spaceId] as const),
  nodeLeases: (spaceId?: string | null, opts?: { includeResults?: boolean }) =>
    spaceId
      ? opts !== undefined
        ? (["v04", "nodeLeases", spaceId, { includeResults: Boolean(opts.includeResults) }] as const)
        : (["v04", "nodeLeases", spaceId] as const)
      : (["v04", "nodeLeases"] as const),
  relayStatus: ["relayStatus"] as const,
  // v0.5 Domain Query Keys (strictly lazy / on-demand, prefix-invalidatable)
  s2Batches: (spaceId: string) => ["s2Batches", spaceId] as const,
  s2Batch: (spaceId: string, batchId: string) => ["s2Batch", spaceId, batchId] as const,
  playbooksV2: (spaceId: string, opts?: { allVersions?: boolean; includeUpcastV1?: boolean }) =>
    opts !== undefined
      ? (["playbooksV2", spaceId, { allVersions: Boolean(opts.allVersions), includeUpcastV1: Boolean(opts.includeUpcastV1) }] as const)
      : (["playbooksV2", spaceId] as const),
  playbookV2Detail: (spaceId: string, idOrSlug: string) => ["playbookV2Detail", spaceId, idOrSlug] as const,
  playbookV2Runs: (spaceId: string, idOrSlug: string, opts?: { limit?: number }) =>
    opts?.limit !== undefined
      ? (["playbookV2Runs", spaceId, idOrSlug, { limit: opts.limit }] as const)
      : (["playbookV2Runs", spaceId, idOrSlug] as const),
  sharedSpaces: ["sharedSpaces"] as const,
  sharedSpaceDetail: (spaceId: string) => ["sharedSpaceDetail", spaceId] as const,
  mcpMemoryClients: ["mcpMemoryClients"] as const,
  mcpMemoryProposals: (spaceId?: string | null, status?: "pending" | "approved" | "rejected", opts?: { limit?: number }) => {
    const tail = opts?.limit !== undefined ? ([{ limit: opts.limit }] as const) : ([] as const);
    if (spaceId) return status ? (["mcpMemoryProposals", spaceId, status, ...tail] as const) : (["mcpMemoryProposals", spaceId, ...tail] as const);
    if (status) return ["mcpMemoryProposals", null, status, ...tail] as const;
    return opts?.limit !== undefined ? (["mcpMemoryProposals", null, null, { limit: opts.limit }] as const) : (["mcpMemoryProposals"] as const);
  },
};
