/**
 * Silan v0.4/v0.5 Governance & Security API Client (18 routes):
 * - Secrets pre-send scan & post-send accident scrub (2)
 * - Trust amortization capability cells & bounded envelope update (7)
 * - Mandates CRUD & authority flip (4)
 * - Deliberation flip (1)
 * - Workstream contract drift scan, list & ack (3)
 * - Encrypted backup restore (1)
 */

import { silanClient } from "./silanClient.ts";
import type { JsonRequester } from "./workspaceApi.ts";
import type {
  AckWorkstreamInput,
  AckWorkstreamResponse,
  BackupRestoreBody,
  BackupRestoreResult,
  CapabilityCell,
  CapabilityCellEvent,
  ContractDriftAlert,
  CreateMandateInput,
  DaemonMandate,
  FlipDeliberationInput,
  FlipDeliberationResponse,
  FlipMandateInput,
  FreezeTrustCellBody,
  RevokeTrustCellBody,
  ScanContractsInput,
  ScanContractsResult,
  ScanSecretInput,
  ScanSecretResponse,
  ScrubAccidentInput,
  ScrubAccidentResult,
} from "../lib/v04Contracts.ts";
import type { UpdateTrustCellEnvelopeInput } from "../lib/v05Contracts.ts";

const enc = encodeURIComponent;

// --- Secrets Pre-Send Scan & Post-Send Scrub (2) ---
export function scanSecretText(
  body: ScanSecretInput,
  requester: JsonRequester = silanClient,
): Promise<ScanSecretResponse> {
  return requester.request<ScanSecretResponse>("POST", "/api/secrets/scan", body);
}

export function scrubSecretAccident(
  body: ScrubAccidentInput,
  requester: JsonRequester = silanClient,
): Promise<ScrubAccidentResult> {
  return requester.request<ScrubAccidentResult>("POST", "/api/secrets/scrub-accident", body);
}

// --- Trust Amortization Capability Cells & Envelope Update (7) ---
export function listSpaceTrustCells(
  spaceId: string,
  requester: JsonRequester = silanClient,
): Promise<{ cells: CapabilityCell[] }> {
  return requester.request<{ cells: CapabilityCell[] }>("GET", `/api/spaces/${enc(spaceId)}/trust-cells`);
}

export function getTrustCell(
  cellId: string,
  requester: JsonRequester = silanClient,
): Promise<{ cell: CapabilityCell }> {
  return requester.request<{ cell: CapabilityCell }>("GET", `/api/trust-cells/${enc(cellId)}`);
}

export function listTrustCellEvents(
  cellId: string,
  opts?: { limit?: number },
  requester: JsonRequester = silanClient,
): Promise<{ events: CapabilityCellEvent[] }> {
  const q = opts?.limit !== undefined ? `?limit=${Math.max(1, Math.floor(opts.limit))}` : "";
  return requester.request<{ events: CapabilityCellEvent[] }>(
    "GET",
    `/api/trust-cells/${enc(cellId)}/events${q}`,
  );
}

export function freezeTrustCell(
  cellId: string,
  body: FreezeTrustCellBody = { unfreeze: false },
  requester: JsonRequester = silanClient,
): Promise<{ cell: CapabilityCell | null }> {
  return requester.request<{ cell: CapabilityCell | null }>(
    "POST",
    `/api/trust-cells/${enc(cellId)}/freeze`,
    { unfreeze: body.unfreeze === true },
  );
}

export function revokeTrustCell(
  cellId: string,
  body: RevokeTrustCellBody = {},
  requester: JsonRequester = silanClient,
): Promise<{ cell: CapabilityCell | null }> {
  return requester.request<{ cell: CapabilityCell | null }>(
    "POST",
    `/api/trust-cells/${enc(cellId)}/revoke`,
    body.reason ? { reason: body.reason } : {},
  );
}

export function resetTrustCell(
  cellId: string,
  requester: JsonRequester = silanClient,
): Promise<{ cell: CapabilityCell | null }> {
  return requester.request<{ cell: CapabilityCell | null }>(
    "POST",
    `/api/trust-cells/${enc(cellId)}/reset`,
    {},
  );
}

export function updateTrustCellEnvelope(
  cellId: string,
  body: UpdateTrustCellEnvelopeInput,
  requester: JsonRequester = silanClient,
): Promise<{ cell: CapabilityCell; widened: boolean }> {
  return requester.request<{ cell: CapabilityCell; widened: boolean }>(
    "PATCH",
    `/api/trust-cells/${enc(cellId)}/envelope`,
    body,
  );
}

// --- Mandates (4) ---
export function createMandate(
  body: CreateMandateInput,
  requester: JsonRequester = silanClient,
): Promise<{ mandate: DaemonMandate }> {
  return requester.request<{ mandate: DaemonMandate }>("POST", "/api/mandates", body);
}

export function listMandates(
  opts?: { spaceId?: string | null },
  requester: JsonRequester = silanClient,
): Promise<{ mandates: DaemonMandate[] }> {
  const q = opts?.spaceId ? `?spaceId=${enc(opts.spaceId)}` : "";
  return requester.request<{ mandates: DaemonMandate[] }>("GET", `/api/mandates${q}`);
}

export function getMandate(
  mandateId: string,
  requester: JsonRequester = silanClient,
): Promise<{ mandate: DaemonMandate }> {
  return requester.request<{ mandate: DaemonMandate }>("GET", `/api/mandates/${enc(mandateId)}`);
}

export function flipMandate(
  mandateId: string,
  body: FlipMandateInput,
  requester: JsonRequester = silanClient,
): Promise<{ mandate: DaemonMandate; previousEpoch: number; authorityEpoch: number }> {
  return requester.request<{ mandate: DaemonMandate; previousEpoch: number; authorityEpoch: number }>(
    "POST",
    `/api/mandates/${enc(mandateId)}/flip`,
    body,
  );
}

// --- Deliberation Flip (1) ---
export function flipDeliberation(
  deliberationId: string,
  body: FlipDeliberationInput,
  requester: JsonRequester = silanClient,
): Promise<FlipDeliberationResponse> {
  return requester.request<FlipDeliberationResponse>(
    "POST",
    `/api/deliberations/${enc(deliberationId)}/flip`,
    body,
  );
}

// --- Workstreams Contract Drift (3) ---
export function scanWorkstreamContracts(
  spaceId: string,
  body: ScanContractsInput = {},
  requester: JsonRequester = silanClient,
): Promise<ScanContractsResult> {
  return requester.request<ScanContractsResult>(
    "POST",
    `/api/spaces/${enc(spaceId)}/workstreams/scan-contracts`,
    body,
  );
}

export function listWorkstreamDrift(
  spaceId: string,
  opts?: { workstreamId?: string | null },
  requester: JsonRequester = silanClient,
): Promise<{ spaceId: string; workstreamId: string | null; alerts: ContractDriftAlert[] }> {
  const q = opts?.workstreamId ? `?workstreamId=${enc(opts.workstreamId)}` : "";
  return requester.request<{ spaceId: string; workstreamId: string | null; alerts: ContractDriftAlert[] }>(
    "GET",
    `/api/spaces/${enc(spaceId)}/workstreams/drift${q}`,
  );
}

export function ackWorkstreamDrift(
  spaceId: string,
  bindingId: string,
  body: AckWorkstreamInput,
  requester: JsonRequester = silanClient,
): Promise<AckWorkstreamResponse> {
  return requester.request<AckWorkstreamResponse>(
    "POST",
    `/api/spaces/${enc(spaceId)}/workstreams/${enc(bindingId)}/ack`,
    body,
  );
}

// --- Encrypted Backup Restore (1) ---
export function restoreEncryptedBackup(
  body: BackupRestoreBody,
  requester: JsonRequester = silanClient,
): Promise<{ restore: BackupRestoreResult }> {
  return requester.request<{ restore: BackupRestoreResult }>("POST", "/api/backup/restore", body);
}
