/**
 * S2 decision secret-redaction scrubbers, query keys/options, and TanStack Query cache
 * patching / invalidation / 410 shred-eviction helpers, re-exported by `useS2Decision.ts`.
 */

import { queryOptions, type QueryClient } from "@tanstack/react-query";
import { getS2Fiber } from "../api/s2Api.ts";
import type { JsonRequester } from "../api/workspaceApi.ts";
import { redactAllSecrets } from "../lib/promptHelpers.ts";
import { queryKeys } from "../lib/queryKeys.ts";
import type { S2ResumeErrorInfo, S2ResumeReceipt } from "../lib/s2ResumeOutcome.ts";
import {
  WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS,
  type BatchCoEditManifest,
  type S2FiberReadSummary,
  type S2WakeRejectedOutcome,
  type WorkspaceGrantOutcome,
  type WorkspaceGrantRevokeOutcome,
} from "../lib/v05Contracts.ts";
import { workspaceGrantsQueryKey } from "./useWorkspaceGrants.ts";

function scrub(text: string): string;
function scrub(text: string | null): string | null;
function scrub(text: string | null): string | null {
  return text === null ? null : redactAllSecrets(text).cleaned;
}

function scrubWakeRejected(w: S2WakeRejectedOutcome | null): S2WakeRejectedOutcome | null {
  if (!w) return null;
  return {
    status: "wake_rejected",
    fiberId: w.fiberId,
    wakeState: w.wakeState,
    ...(w.reason !== undefined ? { reason: scrub(w.reason) } : {}),
  };
}

export function scrubReceipt(receipt: S2ResumeReceipt): S2ResumeReceipt {
  return {
    ...receipt,
    action: {
      ...receipt.action,
      detail: scrub(receipt.action.detail),
      wakeRejected: scrubWakeRejected(receipt.action.wakeRejected),
    },
    grant: {
      ...receipt.grant,
      label: scrub(receipt.grant.label),
      shortLabel: scrub(receipt.grant.shortLabel),
      detail: scrub(receipt.grant.detail),
    },
    continuation: {
      ...receipt.continuation,
      label: scrub(receipt.continuation.label),
      shortLabel: scrub(receipt.continuation.shortLabel),
      detail: scrub(receipt.continuation.detail),
      replyText: scrub(receipt.continuation.replyText),
      replyExcerpt: scrub(receipt.continuation.replyExcerpt),
    },
    noteNotice: scrub(receipt.noteNotice),
    combinedText: scrub(receipt.combinedText),
    toast: scrub(receipt.toast),
    failureNotice: scrub(receipt.failureNotice),
    infoNotice: scrub(receipt.infoNotice),
  };
}

export function scrubErrorInfo(info: S2ResumeErrorInfo): S2ResumeErrorInfo {
  return {
    ...info,
    detail: scrub(info.detail),
    toast: scrub(info.toast),
    notice: scrub(info.notice),
    wakeRejected: scrubWakeRejected(info.wakeRejected),
  };
}

export function scrubGrantOutcome(raw: unknown): WorkspaceGrantOutcome | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  if (rec.status === "failed" && typeof rec.reason === "string" && rec.reason.trim()) {
    return { status: "failed", reason: scrub(rec.reason.trim()) };
  }
  if (
    rec.status === "created" &&
    typeof rec.grantId === "string" &&
    rec.grantId.trim() &&
    typeof rec.grantVersion === "number" &&
    Number.isInteger(rec.grantVersion) &&
    rec.grantVersion >= 1 &&
    rec.term &&
    typeof rec.term === "object"
  ) {
    const term = rec.term as Record<string, unknown>;
    if (term.kind === "until_revoked" && Object.keys(term).length === 1) {
      return { status: "created", grantId: rec.grantId, grantVersion: rec.grantVersion, term: { kind: "until_revoked" } };
    }
    if (
      term.kind === "finite" &&
      Object.keys(term).length === 2 &&
      typeof term.expiresAtMs === "number" &&
      Number.isSafeInteger(term.expiresAtMs) &&
      term.expiresAtMs > 0 &&
      term.expiresAtMs <= WORKSPACE_GRANT_MAX_FINITE_EXPIRES_AT_MS
    ) {
      return {
        status: "created",
        grantId: rec.grantId,
        grantVersion: rec.grantVersion,
        term: { kind: "finite", expiresAtMs: term.expiresAtMs },
      };
    }
  }
  return null;
}

export function scrubGrantRevokeOutcome(raw: unknown): WorkspaceGrantRevokeOutcome | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if (rec.status === "failed" && typeof rec.reason === "string" && rec.reason.trim()) {
    return { status: "failed", reason: scrub(rec.reason.trim()) };
  }
  if (
    (rec.status === "revoked" || rec.status === "already_revoked") &&
    typeof rec.grantId === "string" &&
    rec.grantId.trim() &&
    typeof rec.grantVersion === "number" &&
    Number.isInteger(rec.grantVersion) &&
    rec.grantVersion >= 1 &&
    typeof rec.canonicalMountRoot === "string" &&
    rec.canonicalMountRoot.trim()
  ) {
    const cleanRoot = scrub(rec.canonicalMountRoot.trim());
    if (rec.status === "already_revoked") {
      return {
        status: "already_revoked",
        grantId: rec.grantId.trim(),
        grantVersion: rec.grantVersion,
        canonicalMountRoot: cleanRoot,
      };
    }
    const abortedRunCount =
      typeof rec.abortedRunCount === "number" && Number.isInteger(rec.abortedRunCount) && rec.abortedRunCount >= 0
        ? rec.abortedRunCount
        : undefined;
    const staledFiberIds = Array.isArray(rec.staledFiberIds)
      ? rec.staledFiberIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      : undefined;
    return {
      status: "revoked",
      grantId: rec.grantId.trim(),
      grantVersion: rec.grantVersion,
      canonicalMountRoot: cleanRoot,
      ...(abortedRunCount !== undefined ? { abortedRunCount } : {}),
      ...(staledFiberIds !== undefined ? { staledFiberIds } : {}),
    };
  }
  return null;
}

export function s2DecisionQueryKey(spaceId: string, fiberId: string) {
  return ["s2Decision", spaceId, fiberId] as const;
}

export function s2FiberQueryKey(spaceId: string, fiberId: string) {
  return ["s2Fiber", spaceId, fiberId] as const;
}

/** Lazy read-only S3 fiber query helper (fires zero requests unless explicitly enabled; never retries 404/410). */
export function s2FiberQueryOptions(
  spaceId: string | null,
  fiberId: string | null,
  opts: { enabled: boolean; requester?: JsonRequester },
) {
  return queryOptions<S2FiberReadSummary>({
    queryKey: spaceId && fiberId ? s2FiberQueryKey(spaceId, fiberId) : (["s2Fiber", "__none__"] as const),
    enabled: Boolean(spaceId && fiberId) && opts.enabled,
    retry: false,
    staleTime: 0,
    queryFn: async () => (await getS2Fiber(spaceId!, fiberId!, opts.requester)).fiber,
  });
}

export function updateCachedManifest(qc: QueryClient, spaceId: string, manifest: BatchCoEditManifest): void {
  qc.setQueryData<BatchCoEditManifest>(queryKeys.s2Batch(spaceId, manifest.batchId), manifest);
  qc.setQueryData<BatchCoEditManifest[] | undefined>(queryKeys.s2Batches(spaceId), (prev) => {
    if (!Array.isArray(prev)) return prev;
    let found = false;
    const next = prev.map((b) => {
      if (b.batchId !== manifest.batchId) return b;
      found = true;
      return manifest;
    });
    return found ? next : prev;
  });
}

export function patchCachedBatchStatus(
  qc: QueryClient,
  spaceId: string,
  batchId: string,
  nextStatus: BatchCoEditManifest["status"],
): void {
  const updatedAtMs = Date.now();
  qc.setQueryData<BatchCoEditManifest | undefined>(queryKeys.s2Batch(spaceId, batchId), (prev) =>
    prev ? { ...prev, status: nextStatus, updatedAtMs } : prev,
  );
  qc.setQueryData<BatchCoEditManifest[] | undefined>(queryKeys.s2Batches(spaceId), (prev) =>
    Array.isArray(prev) ? prev.map((b) => (b.batchId === batchId ? { ...b, status: nextStatus, updatedAtMs } : b)) : prev,
  );
}

export function purgeShreddedS2Cache(
  qc: QueryClient,
  spaceId: string,
  opts: { fiberId?: string | null; batchId?: string | null; detail?: string },
): void {
  const fiberId = opts.fiberId ?? null;
  const batchId = opts.batchId ?? null;
  const detail = opts.detail ?? "";
  if (batchId) {
    qc.removeQueries({ queryKey: queryKeys.s2Batch(spaceId, batchId), exact: true });
  }
  if (fiberId) {
    qc.removeQueries({ queryKey: s2FiberQueryKey(spaceId, fiberId), exact: true });
  }
  if (/space\s+['"]?[^'"]+['"]?\s+was\s+crypto-shredded/i.test(detail)) {
    qc.removeQueries({ queryKey: ["s2Batch", spaceId] });
    qc.removeQueries({ queryKey: ["s2Fiber", spaceId] });
    qc.removeQueries({ queryKey: workspaceGrantsQueryKey(spaceId), exact: true });
    qc.removeQueries({ queryKey: queryKeys.s2Batches(spaceId), exact: true });
    for (const q of qc.getQueryCache().findAll({ queryKey: ["s2Decision", spaceId] })) {
      if (!fiberId || q.queryKey[2] !== fiberId) {
        qc.removeQueries({ queryKey: q.queryKey, exact: true });
      }
    }
    return;
  }
  for (const q of qc.getQueryCache().findAll({ queryKey: ["s2Batch", spaceId] })) {
    const cached = q.state.data as BatchCoEditManifest | undefined;
    if (cached && ((fiberId && cached.fiberId === fiberId) || (batchId && cached.batchId === batchId))) {
      qc.removeQueries({ queryKey: q.queryKey, exact: true });
    }
  }
  qc.setQueryData<BatchCoEditManifest[] | undefined>(queryKeys.s2Batches(spaceId), (prev) => {
    if (!Array.isArray(prev)) return prev;
    return prev.filter((b) => (!fiberId || b.fiberId !== fiberId) && (!batchId || b.batchId !== batchId));
  });
}

export function evictStaleS2BatchCache(qc: QueryClient, spaceId: string, batchId: string): void {
  qc.removeQueries({ queryKey: queryKeys.s2Batch(spaceId, batchId), exact: true });
  qc.setQueryData<BatchCoEditManifest[] | undefined>(queryKeys.s2Batches(spaceId), (prev) => {
    if (!Array.isArray(prev)) return prev;
    return prev.filter((b) => b.batchId !== batchId);
  });
}

export async function invalidateRelatedQueries(
  qc: QueryClient,
  spaceId: string,
  batchId: string | null,
  extraBatchIds: readonly string[] = [],
  fiberId?: string | null,
  includeGrants = false,
): Promise<void> {
  const uniqueBatchIds = new Set<string>();
  if (batchId) uniqueBatchIds.add(batchId);
  for (const id of extraBatchIds) {
    if (id) uniqueBatchIds.add(id);
  }
  await Promise.all([
    qc.invalidateQueries({ queryKey: queryKeys.s2Batches(spaceId) }),
    ...Array.from(uniqueBatchIds, (id) => qc.invalidateQueries({ queryKey: queryKeys.s2Batch(spaceId, id) })),
    ...(fiberId ? [qc.invalidateQueries({ queryKey: s2FiberQueryKey(spaceId, fiberId) })] : []),
    ...(includeGrants ? [qc.invalidateQueries({ queryKey: workspaceGrantsQueryKey(spaceId) })] : []),
    qc.invalidateQueries({ queryKey: queryKeys.trustCells(spaceId) }),
    qc.invalidateQueries({ queryKey: queryKeys.spaceSnapshot(spaceId) }),
  ]);
}
