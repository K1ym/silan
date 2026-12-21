/**
 * Silan v0.5 3–5 Person Shared Spaces & Mode B Excerpt API Client (16 routes):
 * Lifecycle & Membership (8), Sync & Honest Forget (3), Mode B & Note Edits (5).
 */

import { silanClient } from "./silanClient.ts";
import { SilanApiError } from "./silanTransport.ts";
import type { DaemonNote, DaemonSpace } from "./silanTypes.ts";
import type { JsonRequester } from "./workspaceApi.ts";
import type { E2eeEnvelopeV1, NodePublicIdentity } from "../lib/v04Contracts.ts";
import type {
  CreateSharedSpaceInput,
  CreateSharedSpaceInviteInput,
  CreateSharedSpaceModeBDraftInput,
  EvictSharedSpaceMemberInput,
  JoinSharedSpaceAsPeerInput,
  JoinSharedSpaceInput,
  PromoteSharedSpaceHostInput,
  PublishSharedSpaceExcerptInput,
  SharedIngestResult,
  SharedSpace,
  SharedSpaceConflictDraftCard,
  SharedSpaceForgetReceipt,
  SharedSpaceInviteResponse,
  SharedSpaceNoteEditInput,
  SharedSpacePrivateDraft,
  SharedSpaceSyncPullResponse,
  SharedSpaceSyncRecord,
} from "../lib/v05Contracts.ts";

const enc = encodeURIComponent;

export interface SharedSpaceDetailResponse {
  sharedSpace: SharedSpace;
  records: SharedSpaceSyncRecord[];
  drafts: SharedSpacePrivateDraft[];
  selfIdentity: NodePublicIdentity;
}

export interface PublishSharedSpaceExcerptResponse {
  effectId: string;
  draftId: string;
  status?: "Prepared" | "Cancelled";
  reservedUnits?: number;
  ok?: boolean;
  state?: string;
  recordId?: string;
  spaceSeq?: number;
  deliveries?: Record<string, string>;
  outcomeDetail?: string;
  disclosureChargedUnits?: number;
}

// --- Lifecycle & Membership (8) ---
export function listSharedSpaces(
  requester: JsonRequester = silanClient,
): Promise<{ sharedSpaces: SharedSpace[]; selfIdentity: NodePublicIdentity }> {
  return requester.request("GET", "/api/shared-spaces");
}

export function createSharedSpace(
  body: CreateSharedSpaceInput,
  requester: JsonRequester = silanClient,
): Promise<{ space: DaemonSpace; sharedSpace: SharedSpace; selfIdentity: NodePublicIdentity }> {
  return requester.request("POST", "/api/shared-spaces", body);
}

export function getSharedSpaceDetail(
  spaceId: string,
  requester: JsonRequester = silanClient,
): Promise<SharedSpaceDetailResponse> {
  return requester.request("GET", `/api/shared-spaces/${enc(spaceId)}`);
}

export function createSharedSpaceInvite(
  spaceId: string,
  body: CreateSharedSpaceInviteInput = {},
  requester: JsonRequester = silanClient,
): Promise<SharedSpaceInviteResponse> {
  return requester.request("POST", `/api/shared-spaces/${enc(spaceId)}/invites`, body);
}

export function joinSharedSpace(
  spaceId: string,
  body: JoinSharedSpaceInput,
  requester: JsonRequester = silanClient,
): Promise<{
  sharedSpace: SharedSpace;
  keyEpoch: number;
  joinerEnvelope: E2eeEnvelopeV1 | null;
  deliveries: Record<string, string>;
}> {
  return requester.request("POST", `/api/shared-spaces/${enc(spaceId)}/join`, body);
}

export function joinSharedSpaceAsPeer(
  body: JoinSharedSpaceAsPeerInput,
  requester: JsonRequester = silanClient,
): Promise<{ space: DaemonSpace; sharedSpace: SharedSpace }> {
  return requester.request("POST", "/api/shared-spaces/join-peer", body);
}

export function evictSharedSpaceMember(
  spaceId: string,
  body: EvictSharedSpaceMemberInput,
  requester: JsonRequester = silanClient,
): Promise<{
  sharedSpace: SharedSpace;
  keyEpoch: number;
  deliveries: Record<string, string>;
  evictedWithoutRemoteRecall: string[];
  honestEvictionDisclosure: string;
}> {
  return requester.request("POST", `/api/shared-spaces/${enc(spaceId)}/evict`, body);
}

export function promoteSharedSpaceHost(
  spaceId: string,
  body: PromoteSharedSpaceHostInput = {},
  requester: JsonRequester = silanClient,
): Promise<{ sharedSpace: SharedSpace; deliveries: Record<string, string> }> {
  return requester.request("POST", `/api/shared-spaces/${enc(spaceId)}/promote-host`, body);
}

// --- Sync & Honest Forget (3) ---
export function pullSharedSpaceSync(
  spaceId: string,
  requester: JsonRequester = silanClient,
): Promise<SharedSpaceSyncPullResponse> {
  return requester.request("POST", `/api/shared-spaces/${enc(spaceId)}/sync/pull`, {});
}

/** Sends a BARE `E2eeEnvelopeV1` body (NOT `{ envelope }`), matching `routes-shared-spaces.ts:375-380`. Throws `SilanApiError` on 4xx. */
export function ingestSharedSpaceSync(
  spaceId: string,
  envelope: E2eeEnvelopeV1,
  requester: JsonRequester = silanClient,
): Promise<Extract<SharedIngestResult, { ok: true }>> {
  return requester.request("POST", `/api/shared-spaces/${enc(spaceId)}/sync/ingest`, envelope);
}

export function forgetSharedSpace(
  spaceId: string,
  requester: JsonRequester = silanClient,
): Promise<{ receipt: SharedSpaceForgetReceipt; shredOutcome: Record<string, unknown> }> {
  return requester.request("POST", `/api/shared-spaces/${enc(spaceId)}/forget`, {});
}

// --- Mode B Drafts, Excerpts & Conflict-Safe Note Edits (5) ---
export function createSharedSpaceModeBDraft(
  spaceId: string,
  body: CreateSharedSpaceModeBDraftInput,
  requester: JsonRequester = silanClient,
): Promise<{ draft: SharedSpacePrivateDraft; modeBNonExportingVerified: boolean; pcTaint: "L_public" | "L_secret" }> {
  return requester.request("POST", `/api/shared-spaces/${enc(spaceId)}/mode-b/drafts`, body);
}

export function publishSharedSpaceExcerpt(
  spaceId: string,
  body: PublishSharedSpaceExcerptInput,
  requester: JsonRequester = silanClient,
): Promise<PublishSharedSpaceExcerptResponse> {
  return requester.request("POST", `/api/shared-spaces/${enc(spaceId)}/publish-excerpt`, body);
}

export function dispatchSharedSpaceEffect(
  spaceId: string,
  effectId: string,
  body: { noteId?: string; baseRevision?: number } = {},
  requester: JsonRequester = silanClient,
): Promise<PublishSharedSpaceExcerptResponse> {
  return requester.request("POST", `/api/shared-spaces/${enc(spaceId)}/effects/${enc(effectId)}/dispatch`, body);
}

export function cancelSharedSpaceEffect(
  spaceId: string,
  effectId: string,
  requester: JsonRequester = silanClient,
): Promise<{ status: "Cancelled"; effectId: string; draftId: string; disclosureChargedUnits: number }> {
  return requester.request("POST", `/api/shared-spaces/${enc(spaceId)}/effects/${enc(effectId)}/cancel`, {});
}

export function editSharedSpaceNote(
  spaceId: string,
  noteId: string,
  body: SharedSpaceNoteEditInput,
  requester: JsonRequester = silanClient,
): Promise<{ note: DaemonNote | null; effectId: string; recordId: string; spaceSeq: number; deliveries: Record<string, string> }> {
  return requester.request("POST", `/api/shared-spaces/${enc(spaceId)}/notes/${enc(noteId)}/edits`, body);
}

/** Extracts `conflictCard` from HTTP 409 `NoteRevisionConflict` errors thrown by Mode B or note edit routes. */
export function extractSharedConflictCard(err: unknown): SharedSpaceConflictDraftCard | null {
  if (!(err instanceof SilanApiError) || err.status !== 409) return null;
  const raw = err.details?.conflictCard;
  if (!raw || typeof raw !== "object") return null;
  const c = raw as Record<string, unknown>;
  if (
    typeof c.noteId !== "string" || typeof c.spaceId !== "string" ||
    typeof c.expectedRevision !== "number" || typeof c.actualRevision !== "number" ||
    typeof c.localProposedMarkdown !== "string" || typeof c.remoteCurrentMarkdown !== "string" ||
    !Array.isArray(c.conflicts) || typeof c.createdAtMs !== "number"
  ) {
    return null;
  }
  return {
    noteId: c.noteId,
    spaceId: c.spaceId,
    expectedRevision: c.expectedRevision,
    actualRevision: c.actualRevision,
    localProposedMarkdown: c.localProposedMarkdown,
    remoteCurrentMarkdown: c.remoteCurrentMarkdown,
    conflicts: c.conflicts as Record<string, unknown>[],
    createdAtMs: c.createdAtMs,
  };
}
