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
  collaboration: (spaceId?: string | null) =>
    spaceId ? (["collaboration", spaceId] as const) : (["collaboration"] as const),
  // v0.4 Domain Query Keys (strictly lazy / on-demand)
  spacePlans: (spaceId: string) => ["spacePlans", spaceId] as const,
  planRun: (runId: string) => ["planRun", runId] as const,
  playbooks: ["playbooks"] as const,
  recipeTemplates: ["recipeTemplates"] as const,
  isolatedRuns: (spaceId?: string | null) =>
    spaceId ? (["isolatedRuns", spaceId] as const) : (["isolatedRuns"] as const),
  trustCells: (spaceId: string) => ["trustCells", spaceId] as const,
  trustCellEvents: (cellId: string) => ["trustCellEvents", cellId] as const,
  workstreamDrift: (spaceId: string, workstreamId?: string | null) =>
    workstreamId
      ? (["workstreamDrift", spaceId, workstreamId] as const)
      : (["workstreamDrift", spaceId] as const),
  connectorAccounts: (spaceId?: string | null) =>
    spaceId ? (["connectorAccounts", spaceId] as const) : (["connectorAccounts"] as const),
  connectorItems: (spaceId: string, accountId: string) =>
    ["connectorItems", spaceId, accountId] as const,
  connectorDrafts: (spaceId: string, accountId: string) =>
    ["connectorDrafts", spaceId, accountId] as const,
  mcpCatalog: (q?: string, category?: string) =>
    ["mcpCatalog", q ?? "", category ?? ""] as const,
  mcpConnectors: (spaceId?: string | null) =>
    spaceId ? (["mcpConnectors", spaceId] as const) : (["mcpConnectors"] as const),
  mcpTools: (connectorId: string, spaceId: string) =>
    ["mcpTools", connectorId, spaceId] as const,
  nodes: (spaceId?: string | null) =>
    spaceId ? (["nodes", spaceId] as const) : (["nodes"] as const),
  nodeLeases: (spaceId: string) => ["nodeLeases", spaceId] as const,
  relayStatus: ["relayStatus"] as const,
};
