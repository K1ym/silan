/** S2 Co-Edit Batch & Suspended Fiber API client (incl. S3 `getS2Fiber`, `detachOnDisconnect` & `grantDecision` no-downgrade). */

import { silanClient } from "./silanClient.ts";
import { SilanApiError } from "./silanTransport.ts";
import type { JsonRequester } from "./workspaceApi.ts";
import type {
  BatchCoEditManifest, CoEditStageOutcome, ResumeS2FiberBody, S2BatchUndoOutcome,
  S2FiberReadSummary, S2FiberResumeOutcome, S2WakeRejectedOutcome, StageS2BatchBody, WorkspaceGrantDecision,
} from "../lib/v05Contracts.ts";

const enc = encodeURIComponent;

export function listS2Batches(spaceId: string, requester: JsonRequester = silanClient): Promise<{ batches: BatchCoEditManifest[] }> {
  return requester.request<{ batches: BatchCoEditManifest[] }>("GET", `/api/spaces/${enc(spaceId)}/s2/batches`);
}

export function getS2Batch(spaceId: string, batchId: string, requester: JsonRequester = silanClient): Promise<{ batch: BatchCoEditManifest }> {
  return requester.request<{ batch: BatchCoEditManifest }>("GET", `/api/spaces/${enc(spaceId)}/s2/batches/${enc(batchId)}`);
}

export function getS2Fiber(spaceId: string, fiberId: string, requester: JsonRequester = silanClient): Promise<{ fiber: S2FiberReadSummary }> {
  return requester.request<{ fiber: S2FiberReadSummary }>("GET", `/api/spaces/${enc(spaceId)}/s2/fibers/${enc(fiberId)}`);
}

export function stageS2Batch(spaceId: string, body: StageS2BatchBody, requester: JsonRequester = silanClient): Promise<CoEditStageOutcome> {
  return requester.request<CoEditStageOutcome>("POST", `/api/spaces/${enc(spaceId)}/s2/batches`, body);
}

/** Carrying `grantDecision` strictly forbids HTTP 400 legacy downgrade/replay on older daemons. */
export type ResumeS2FiberRequestBody = ResumeS2FiberBody & {
  continueRun?: boolean; detachOnDisconnect?: boolean; grantDecision?: WorkspaceGrantDecision;
};
export interface ResumeS2FiberCallResult {
  outcome: Exclude<S2FiberResumeOutcome, S2WakeRejectedOutcome>;
  requestedContinueRun: boolean; legacyFallback: boolean; detachedFallback?: boolean;
}

function makeUnrecognizedKeyRx(key: string): RegExp {
  return new RegExp(
    `(?:unrecognized_keys?|unrecognized key(?:\\(s\\))?|unknown[_ ]?key|additional[_ ]?propert(?:y|ies)|unexpected[_ ]?key|invalid[_ ]?key)[^\\n.;]{0,40}['"\`]?${key}['"\`]?(?![A-Za-z0-9_])|['"\`]${key}['"\`][^\\n.;]{0,30}\\b(?:is\\s+)?(?:unrecognized|unknown|not allowed|unexpected)\\b`,
    "i",
  );
}
const CONTINUE_RUN_RX = makeUnrecognizedKeyRx("continueRun");
const DETACH_ON_DISCONNECT_RX = makeUnrecognizedKeyRx("detachOnDisconnect");

function hasOnlyAllowedKeys(keys: unknown, allowed: readonly string[]): boolean {
  return Array.isArray(keys) && keys.length > 0 && keys.every((k) => typeof k === "string" && allowed.includes(k));
}

function extractStructuredKeys(details: Record<string, unknown> | undefined, allowed: readonly string[], rx: RegExp): boolean {
  if (!details) return false;
  if (hasOnlyAllowedKeys(details.keys, allowed)) {
    const code = typeof details.code === "string" ? details.code : "";
    if (!code || /unrecognized|unknown|additional|unexpected/i.test(code)) return true;
  }
  const issues = Array.isArray(details.issues) ? details.issues : Array.isArray(details.errors) ? details.errors : null;
  if (!issues) return false;
  for (const item of issues) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const code = typeof rec.code === "string" ? rec.code : "";
    if (/unrecognized_keys?|unknown_key|additional_properties/i.test(code) && hasOnlyAllowedKeys(rec.keys, allowed)) return true;
    if (typeof rec.message === "string" && rx.test(rec.message)) return true;
  }
  return false;
}

function isUnsupportedKeysError(err: unknown, allowed: readonly string[], rx: RegExp): boolean {
  if (!(err instanceof SilanApiError) || err.status !== 400) return false;
  if (extractStructuredKeys(err.details, allowed, rx)) return true;
  const rawDetailError = typeof err.details?.error === "string" ? err.details.error : "";
  return rx.test(err.code) || rx.test(err.message) || rx.test(rawDetailError);
}

export async function resumeS2FiberWithMeta(
  spaceId: string, fiberId: string, body: ResumeS2FiberRequestBody, requester: JsonRequester = silanClient,
): Promise<ResumeS2FiberCallResult> {
  const path = `/api/spaces/${enc(spaceId)}/s2/fibers/${enc(fiberId)}/resume`;
  const requestedContinueRun = body.continueRun === true;
  const hasGrantDecision = body.grantDecision !== undefined;
  const post = (p: ResumeS2FiberRequestBody) => requester.request<Exclude<S2FiberResumeOutcome, S2WakeRejectedOutcome>>("POST", path, p);
  try {
    return { outcome: await post(body), requestedContinueRun, legacyFallback: false };
  } catch (err) {
    // S3 invariant: never strip/downgrade or replay a resume payload carrying `grantDecision`.
    if (hasGrantDecision) throw err;
    if (body.detachOnDisconnect !== undefined && isUnsupportedKeysError(err, ["detachOnDisconnect", "continueRun"], DETACH_ON_DISCONNECT_RX)) {
      const { detachOnDisconnect: _omitDetach, ...withoutDetach } = body;
      try {
        return { outcome: await post(withoutDetach), requestedContinueRun, legacyFallback: false, detachedFallback: true };
      } catch (err2) {
        if (withoutDetach.continueRun !== undefined && isUnsupportedKeysError(err2, ["continueRun"], CONTINUE_RUN_RX)) {
          const { continueRun: _omitCont, ...legacyBody } = withoutDetach;
          return { outcome: await post(legacyBody), requestedContinueRun, legacyFallback: true, detachedFallback: true };
        }
        throw err2;
      }
    }
    if (body.continueRun !== undefined && isUnsupportedKeysError(err, ["continueRun"], CONTINUE_RUN_RX)) {
      const { continueRun: _omit, detachOnDisconnect: _omitDetach, ...legacyBody } = body;
      return { outcome: await post(legacyBody), requestedContinueRun, legacyFallback: true };
    }
    throw err;
  }
}

export async function resumeS2Fiber(
  spaceId: string, fiberId: string, body: ResumeS2FiberRequestBody, requester: JsonRequester = silanClient,
): Promise<Exclude<S2FiberResumeOutcome, S2WakeRejectedOutcome>> {
  return (await resumeS2FiberWithMeta(spaceId, fiberId, body, requester)).outcome;
}

export function undoS2Batch(spaceId: string, batchId: string, requester: JsonRequester = silanClient): Promise<S2BatchUndoOutcome> {
  return requester.request<S2BatchUndoOutcome>("POST", `/api/spaces/${enc(spaceId)}/s2/batches/${enc(batchId)}/undo`, {});
}

/** Extracts structured `409 wake_rejected` payload returned by `routes/s2.ts` (no `error` key). */
export function extractS2WakeRejected(err: unknown): S2WakeRejectedOutcome | null {
  if (!(err instanceof SilanApiError) || err.status !== 409) return null;
  const d = err.details;
  if (!d || d.status !== "wake_rejected" || typeof d.fiberId !== "string" || typeof d.wakeState !== "string") return null;
  return { status: "wake_rejected", fiberId: d.fiberId, wakeState: d.wakeState, ...(typeof d.reason === "string" ? { reason: d.reason } : {}) };
}
