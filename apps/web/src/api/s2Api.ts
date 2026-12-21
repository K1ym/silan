/**
 * Silan v0.5 S2 Execution Kernel Co-Edit Batch & Suspended Fiber API Client (5 routes):
 * - GET  /api/spaces/:id/s2/batches
 * - GET  /api/spaces/:id/s2/batches/:batchId
 * - POST /api/spaces/:id/s2/batches
 * - POST /api/spaces/:id/s2/fibers/:fiberId/resume
 * - POST /api/spaces/:id/s2/batches/:batchId/undo
 */

import { silanClient } from "./silanClient.ts";
import { SilanApiError } from "./silanTransport.ts";
import type { JsonRequester } from "./workspaceApi.ts";
import type {
  BatchCoEditManifest,
  CoEditStageOutcome,
  ResumeS2FiberBody,
  S2BatchUndoOutcome,
  S2FiberResumeOutcome,
  S2WakeRejectedOutcome,
  StageS2BatchBody,
} from "../lib/v05Contracts.ts";

const enc = encodeURIComponent;

export function listS2Batches(
  spaceId: string,
  requester: JsonRequester = silanClient,
): Promise<{ batches: BatchCoEditManifest[] }> {
  return requester.request<{ batches: BatchCoEditManifest[] }>(
    "GET",
    `/api/spaces/${enc(spaceId)}/s2/batches`,
  );
}

export function getS2Batch(
  spaceId: string,
  batchId: string,
  requester: JsonRequester = silanClient,
): Promise<{ batch: BatchCoEditManifest }> {
  return requester.request<{ batch: BatchCoEditManifest }>(
    "GET",
    `/api/spaces/${enc(spaceId)}/s2/batches/${enc(batchId)}`,
  );
}

export function stageS2Batch(
  spaceId: string,
  body: StageS2BatchBody,
  requester: JsonRequester = silanClient,
): Promise<CoEditStageOutcome> {
  return requester.request<CoEditStageOutcome>(
    "POST",
    `/api/spaces/${enc(spaceId)}/s2/batches`,
    body,
  );
}

export function resumeS2Fiber(
  spaceId: string,
  fiberId: string,
  body: ResumeS2FiberBody,
  requester: JsonRequester = silanClient,
): Promise<Exclude<S2FiberResumeOutcome, S2WakeRejectedOutcome>> {
  return requester.request<Exclude<S2FiberResumeOutcome, S2WakeRejectedOutcome>>(
    "POST",
    `/api/spaces/${enc(spaceId)}/s2/fibers/${enc(fiberId)}/resume`,
    body,
  );
}

export function undoS2Batch(
  spaceId: string,
  batchId: string,
  requester: JsonRequester = silanClient,
): Promise<S2BatchUndoOutcome> {
  return requester.request<S2BatchUndoOutcome>(
    "POST",
    `/api/spaces/${enc(spaceId)}/s2/batches/${enc(batchId)}/undo`,
    {},
  );
}

/**
 * Extracts structured `409 wake_rejected` payload returned by `routes-s2.ts:258-260`,
 * where daemon returns `{ status: "wake_rejected", fiberId, wakeState, reason? }` with no `error` key.
 */
export function extractS2WakeRejected(err: unknown): S2WakeRejectedOutcome | null {
  if (!(err instanceof SilanApiError) || err.status !== 409) return null;
  const d = err.details;
  if (!d || d.status !== "wake_rejected") return null;
  if (typeof d.fiberId !== "string" || typeof d.wakeState !== "string") return null;
  return {
    status: "wake_rejected",
    fiberId: d.fiberId,
    wakeState: d.wakeState,
    ...(typeof d.reason === "string" ? { reason: d.reason } : {}),
  };
}
