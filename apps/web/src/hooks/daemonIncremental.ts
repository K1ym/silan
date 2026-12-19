/**
 * Thin compatibility shim (`<= 50 LOC`) mapping legacy `RefreshSlice` identifiers
 * to canonical React Query keys. Live WS event routing lives in `lib/wsQueryPatcher.ts`.
 */

import { queryKeys } from "@/lib/queryKeys";

export type SpaceScopedSlice = "notes" | "deliberations" | "workstreams";

export type RefreshSlice =
  | "memories"
  | SpaceScopedSlice
  | "commitments"
  | "effects"
  | "threads"
  | "secrets"
  | "privacy"
  | "spend"
  | "providers"
  | "modelSettings"
  | "full";

export function mapSlicesToQueryKeys(
  slices: readonly RefreshSlice[],
  spaceIds?: readonly string[],
): (readonly unknown[])[] {
  const keys: (readonly unknown[])[] = [];
  for (const s of slices) {
    if (s === "full") keys.push(queryKeys.workspaceBootstrap);
    else if (s === "memories") keys.push(queryKeys.memories);
    else if (s === "commitments") keys.push(queryKeys.commitments);
    else if (s === "effects") keys.push(queryKeys.effects);
    else if (s === "threads") keys.push(queryKeys.threads);
    else if (s === "secrets") keys.push(queryKeys.secrets);
    else if (s === "privacy") keys.push(queryKeys.privacyAudit);
    else if (s === "spend") keys.push(queryKeys.spend);
    else if (s === "providers") keys.push(queryKeys.onboardingProbe);
    else if (s === "modelSettings") keys.push(queryKeys.modelSettings);
    else if (s === "notes" || s === "deliberations" || s === "workstreams") {
      if (spaceIds && spaceIds.length > 0) {
        for (const id of spaceIds) keys.push(queryKeys.spaceSnapshot(id));
      } else {
        keys.push(queryKeys.allSpaceSnapshots);
      }
    }
  }
  return keys;
}
