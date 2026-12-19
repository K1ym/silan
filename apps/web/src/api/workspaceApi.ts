/**
 * v0.4 Workspace Bootstrap & On-Demand Space Snapshot Client (`apps/web/src/api/workspaceApi.ts`):
 * - Aligned 1:1 with `packages/contracts/src/v04-workspace-bootstrap.ts`.
 * - Automatic `404` / `410 CompartmentShredded` stale-`activeSpaceId` recovery on bootstrap.
 * - Strictly browser-pure Ring-2 transport (zero `node:*` imports).
 */

import { SilanApiError } from "./silanTransport.ts";
import type { SpaceSnapshotResponse, WorkspaceBootstrapResponse } from "./workspaceTypes.ts";

export type * from "./workspaceTypes.ts";

export type WorkspaceBootstrapOptions = {
  includeArchived?: boolean;
  activeSpaceId?: string | null;
  includeFiles?: boolean;
};

export type WorkspaceBootstrapResult = {
  data: WorkspaceBootstrapResponse;
  clearedStaleSpaceId: boolean;
};

export type SpaceSnapshotOptions = {
  includeArchived?: boolean;
  includeFiles?: boolean;
  memoryLimit?: number;
  conversationLimit?: number;
};

export interface JsonRequester {
  request<T>(method: string, path: string, body?: unknown): Promise<T>;
}

export function buildWorkspaceBootstrapPath(opts?: WorkspaceBootstrapOptions): string {
  const params = new URLSearchParams();
  params.set("includeArchived", opts?.includeArchived === false ? "false" : "true");
  params.set("includeFiles", opts?.includeFiles === true ? "true" : "false");
  const activeSpaceId = opts?.activeSpaceId?.trim();
  if (activeSpaceId) params.set("activeSpaceId", activeSpaceId);
  return `/api/workspace/bootstrap?${params.toString()}`;
}

export function buildSpaceSnapshotPath(spaceId: string, opts?: SpaceSnapshotOptions): string {
  const params = new URLSearchParams();
  params.set("includeFiles", opts?.includeFiles === true ? "true" : "false");
  if (opts?.includeArchived) params.set("includeArchived", "true");
  if (opts?.memoryLimit !== undefined) params.set("memoryLimit", String(opts.memoryLimit));
  if (opts?.conversationLimit !== undefined) params.set("conversationLimit", String(opts.conversationLimit));
  return `/api/spaces/${encodeURIComponent(spaceId)}/snapshot?${params.toString()}`;
}

export async function fetchWorkspaceBootstrap(
  requester: JsonRequester,
  opts?: WorkspaceBootstrapOptions,
): Promise<WorkspaceBootstrapResult> {
  const requestedSpaceId = opts?.activeSpaceId?.trim() || null;
  try {
    const data = await requester.request<WorkspaceBootstrapResponse>(
      "GET",
      buildWorkspaceBootstrapPath({
        includeArchived: opts?.includeArchived ?? true,
        activeSpaceId: requestedSpaceId,
        includeFiles: opts?.includeFiles ?? false,
      }),
    );
    return { data, clearedStaleSpaceId: false };
  } catch (err) {
    if (
      requestedSpaceId &&
      err instanceof SilanApiError &&
      (err.status === 404 || err.status === 410)
    ) {
      const data = await requester.request<WorkspaceBootstrapResponse>(
        "GET",
        buildWorkspaceBootstrapPath({
          includeArchived: opts?.includeArchived ?? true,
          activeSpaceId: null,
          includeFiles: opts?.includeFiles ?? false,
        }),
      );
      return { data, clearedStaleSpaceId: true };
    }
    throw err;
  }
}

export function fetchSpaceSnapshot(
  requester: JsonRequester,
  spaceId: string,
  opts?: SpaceSnapshotOptions,
): Promise<SpaceSnapshotResponse> {
  return requester.request<SpaceSnapshotResponse>("GET", buildSpaceSnapshotPath(spaceId, opts));
}
