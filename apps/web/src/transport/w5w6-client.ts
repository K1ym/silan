import type { CompartmentShreddedError, TensionPredicate } from "@silan/contracts";
import type { SilanDaemonClient } from "./daemon-client.ts";
import { DaemonApiError } from "./types.ts";
import type {
  AudioMemoRequestInput,
  AudioMemoResponseView,
  ChoosePreferenceCalibrationInput,
  CrossSpaceAnalogiesResponseView,
  ExportSpaceRecipeResponseView,
  FederationIdentityCard,
  FederationPeer,
  FolderIcebreakerRequestInput,
  FolderIcebreakerResponseView,
  ImportSpaceRecipeResponseView,
  IncomingClaim,
  IncomingClaimDecision,
  IncomingClaimStatus,
  PeriodicReviewRequestInput,
  PeriodicReviewResponseView,
  PreferenceCalibrationRequestInput,
  PreferenceCalibrationResponseView,
  ProactiveTriggerConfigResponseView,
  RegisterFederationPeerRequestInput,
  SpaceRecipePackage,
  SystemLockResponseView,
  SystemTraySummaryView,
  UpdateProactiveTriggerConfigBody,
} from "./w5w6-types.ts";

export type W5W6Shredded410Handler = (
  shredded: CompartmentShreddedError,
  hint?: { readonly spaceId?: string; readonly compartmentId?: string },
) => void;

export interface SilanW5W6ClientOptions {
  readonly onShredded410?: W5W6Shredded410Handler;
}

/**
 * Typed frontend transport adapter for BE-W5 & BE-W6 Daemon routes:
 * - Periodic Review (F-02.09) & Folder Icebreaker (F-01.02)
 * - Cross-Space Structural Analogies (F-02.04) & 2-Option Preference Calibration (F-01.09)
 * - Portable Space Recipes Export/Import & Proactive Triggers (default OFF)
 * - Pluggable Audio Memo / ASR Transcription (honest 503 when unconfigured)
 * - Cross-Instance Federation Identity, Peers & Read-Only IncomingClaim Inbox
 * - One-Click System RAM KEK Lock (`POST /api/system/lock`)
 */
export class SilanW5W6Client {
  private readonly daemon: SilanDaemonClient;
  private readonly onShredded410?: W5W6Shredded410Handler;

  constructor(daemon: SilanDaemonClient, options: SilanW5W6ClientOptions = {}) {
    this.daemon = daemon;
    this.onShredded410 = options.onShredded410;
  }

  private async request<T>(
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    opts?: {
      query?: Record<string, string | number | boolean | undefined>;
      body?: unknown;
      signal?: AbortSignal;
    },
    hint?: { readonly spaceId?: string; readonly compartmentId?: string },
  ): Promise<T> {
    try {
      return await this.daemon.sendJson<T>(method, path, opts);
    } catch (err) {
      if (err instanceof DaemonApiError && err.shredded410) {
        this.onShredded410?.(err.shredded410, hint);
      }
      throw err;
    }
  }

  // ── BE-W6: Today & Cognition Onboarding ───────────────────────────────────

  runPeriodicReview(
    spaceId: string,
    input: PeriodicReviewRequestInput = {},
    signal?: AbortSignal,
  ): Promise<PeriodicReviewResponseView> {
    return this.request(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/periodic-review`,
      { body: input, signal },
      { spaceId },
    );
  }

  runFolderIcebreaker(
    spaceId: string,
    input: FolderIcebreakerRequestInput = {},
    signal?: AbortSignal,
  ): Promise<FolderIcebreakerResponseView> {
    return this.request(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/folder-icebreaker`,
      { body: input, signal },
      { spaceId },
    );
  }

  queryCrossSpaceAnalogies(
    spaceId: string,
    opts?: {
      query?: string;
      predicate?: TensionPredicate;
      limit?: number;
      minScore?: number;
      signal?: AbortSignal;
    },
  ): Promise<CrossSpaceAnalogiesResponseView> {
    return this.request(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/analogies`,
      {
        query: {
          query: opts?.query,
          predicate: opts?.predicate,
          limit: opts?.limit,
          minScore: opts?.minScore,
        },
        signal: opts?.signal,
      },
      { spaceId },
    );
  }

  generatePreferenceCalibration(
    spaceId: string,
    input: PreferenceCalibrationRequestInput = {},
    signal?: AbortSignal,
  ): Promise<PreferenceCalibrationResponseView> {
    return this.request(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/preference-calibration`,
      { body: input, signal },
      { spaceId },
    );
  }

  choosePreferenceCalibration(
    spaceId: string,
    input: ChoosePreferenceCalibrationInput,
    signal?: AbortSignal,
  ): Promise<unknown> {
    return this.request(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/preference-calibration/choose`,
      { body: input, signal },
      { spaceId },
    );
  }

  // ── BE-W5: Portable Space Recipes & Proactive Triggers ────────────────────

  exportSpaceRecipe(
    spaceId: string,
    signal?: AbortSignal,
  ): Promise<ExportSpaceRecipeResponseView> {
    return this.request(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/recipe/export`,
      { signal },
      { spaceId },
    );
  }

  importSpaceRecipe(
    input: { readonly recipe: SpaceRecipePackage; readonly spaceName?: string },
    signal?: AbortSignal,
  ): Promise<ImportSpaceRecipeResponseView> {
    return this.request("POST", "/api/spaces/recipes/import", { body: input, signal });
  }

  getProactiveTriggers(
    spaceId: string,
    signal?: AbortSignal,
  ): Promise<ProactiveTriggerConfigResponseView> {
    return this.request(
      "GET",
      `/api/spaces/${encodeURIComponent(spaceId)}/proactive-triggers`,
      { signal },
      { spaceId },
    );
  }

  updateProactiveTriggers(
    spaceId: string,
    patch: UpdateProactiveTriggerConfigBody,
    signal?: AbortSignal,
  ): Promise<ProactiveTriggerConfigResponseView> {
    return this.request(
      "PUT",
      `/api/spaces/${encodeURIComponent(spaceId)}/proactive-triggers`,
      { body: patch, signal },
      { spaceId },
    );
  }

  // ── BE-W5: Pluggable Voice / Audio Memo (ASR) ─────────────────────────────

  transcribeAudioMemo(
    spaceId: string,
    input: AudioMemoRequestInput,
    signal?: AbortSignal,
  ): Promise<AudioMemoResponseView> {
    return this.request(
      "POST",
      `/api/spaces/${encodeURIComponent(spaceId)}/audio/memo`,
      { body: input, signal },
      { spaceId },
    );
  }

  // ── BE-W6: Cross-Instance Federation (Read-Only Inbox) ────────────────────

  getFederationIdentity(signal?: AbortSignal): Promise<{ identity: FederationIdentityCard }> {
    return this.request("GET", "/api/federation/identity", { signal });
  }

  listFederationPeers(
    opts?: { includeRevoked?: boolean; signal?: AbortSignal },
  ): Promise<{ peers: readonly FederationPeer[] }> {
    return this.request("GET", "/api/federation/peers", {
      query: { includeRevoked: opts?.includeRevoked ? "true" : undefined },
      signal: opts?.signal,
    });
  }

  registerFederationPeer(
    input: RegisterFederationPeerRequestInput,
    signal?: AbortSignal,
  ): Promise<{ peer: FederationPeer }> {
    return this.request("POST", "/api/federation/peers", { body: input, signal });
  }

  revokeFederationPeer(peerId: string, signal?: AbortSignal): Promise<{ peer: FederationPeer }> {
    return this.request("DELETE", `/api/federation/peers/${encodeURIComponent(peerId)}`, { signal });
  }

  listFederationInbox(
    opts?: { spaceId?: string; status?: IncomingClaimStatus; limit?: number; signal?: AbortSignal },
  ): Promise<{ claims: readonly IncomingClaim[] }> {
    return this.request("GET", "/api/federation/inbox", {
      query: { spaceId: opts?.spaceId, status: opts?.status, limit: opts?.limit },
      signal: opts?.signal,
    });
  }

  decideFederationClaim(
    claimId: string,
    decision: IncomingClaimDecision,
    signal?: AbortSignal,
  ): Promise<{ claim: IncomingClaim; adoptedNote?: { readonly id: string; readonly title: string } }> {
    return this.request(
      "POST",
      `/api/federation/inbox/${encodeURIComponent(claimId)}/decide`,
      { body: decision, signal },
    );
  }

  // ── BE-W6: System RAM KEK Lock & Tray Summary ─────────────────────────────

  lockSystemVault(signal?: AbortSignal): Promise<SystemLockResponseView> {
    return this.request("POST", "/api/system/lock", { body: {}, signal });
  }

  getSystemTraySummary(signal?: AbortSignal): Promise<SystemTraySummaryView> {
    return this.request("GET", "/api/system/tray-summary", { signal });
  }
}

export function createW5W6Client(
  daemon: SilanDaemonClient,
  options: SilanW5W6ClientOptions = {},
): SilanW5W6Client {
  return new SilanW5W6Client(daemon, options);
}
