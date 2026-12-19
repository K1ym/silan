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
};
