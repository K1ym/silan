import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_CLOUD_APP_ORIGIN,
  DEFAULT_CLOUD_CLERK_ISSUER,
  DEFAULT_CLOUD_RELAY_URL,
  type CloudConnectDeviceAuthPollResponse,
  type CloudConnectDeviceAuthStartRequest,
  type CloudConnectDeviceAuthStartResponse,
  type CloudConnectEnvironmentsResponse,
  type CloudConnectLinkRequest,
  type CloudConnectManagedEndpoint,
  type CloudConnectProbeRequest,
  type CloudConnectProbeResponse,
  type CloudConnectStatusResponse,
  type CloudConnectUnlinkRequest,
} from "../../../../packages/contracts/src/index.ts";
import {
  buildEnvironmentDescriptor,
  CloudConnectError,
  generateEnvironmentEd25519KeyPair,
  JtiReplayGuard,
  ManagedCloudflaredSupervisor,
  normalizeBaseUrl,
  pollClerkDeviceToken,
  probeCloudConnectConnectivity,
  RELAY_HEALTH_REQUEST_TYP,
  RELAY_HEALTH_RESPONSE_TYP,
  RELAY_LINK_PROOF_TYP,
  RELAY_MANAGED_TUNNEL_RECOVERY_TYP,
  RELAY_MINT_REQUEST_TYP,
  RELAY_MINT_RESPONSE_TYP,
  RelayControlPlaneClient,
  signRelayEdDsaJwt,
  startClerkDeviceAuthorization,
  verifyRelayEdDsaJwt,
  type CloudConnectFetch,
  type CloudflaredSpawnFn,
  type RelayEnvironmentDescriptor,
} from "../../../../packages/ports/src/cloud/index.ts";
import {
  atomicWriteSecretFile,
  readSecretFileChecked,
  secureDeleteFile,
  zeroBuffer,
} from "../../../../packages/secrets/src/index.ts";
import type { DaemonAuthContext } from "../types.ts";

const CLOUD_BOOTSTRAP_TTL_MS = 5 * 60_000;
const MAX_CLOUD_BOOTSTRAP_CREDS = 64;
const MAX_DEVICE_AUTH_FLOWS = 16;

interface PersistedCloudConnectState {
  readonly schemaVersion: 1;
  readonly environmentId: string;
  readonly environmentLabel: string;
  readonly environmentPublicKeyPem: string;
  readonly relayUrl: string;
  readonly relayIssuer: string | null;
  readonly clerkIssuer: string;
  readonly linked: boolean;
  readonly cloudUserId: string | null;
  readonly endpoint: CloudConnectManagedEndpoint | null;
  readonly tunnelId: string | null;
  readonly tunnelName: string | null;
  readonly cloudMintPublicKey: string | null;
  readonly linkedAtMs: number | null;
}

interface PendingDeviceAuthFlow {
  readonly flowId: string;
  readonly clerkIssuer: string;
  readonly clientId: string;
  readonly deviceCode: string;
  readonly expiresAtMs: number;
  accessToken: string | null;
}

interface CloudBootstrapCredentialEntry {
  readonly cloudUserId: string;
  readonly clientProofKeyThumbprint: string;
  readonly expiresAtMs: number;
}

export interface CloudConnectServiceOptions {
  readonly dataDir: string;
  readonly secretsDir: string;
  readonly getLocalOrigin: () => { readonly host: string; readonly port: number };
  readonly serverVersion: string;
  readonly defaultRelayUrl?: string;
  readonly defaultClerkIssuer?: string;
  readonly defaultClerkClientId?: string;
  readonly cloudflaredBinaryPath?: string;
  readonly fetchFn?: CloudConnectFetch;
  readonly spawnFn?: CloudflaredSpawnFn;
  readonly nowMs?: () => number;
}

function defaultHostLabel(): string {
  const host = os.hostname().trim();
  return host.length > 0 ? `Silan (${host})` : "Silan Host";
}

function readSecretStringIfPresent(filePath: string): string | null {
  if (!fs.existsSync(filePath)) return null;
  const raw = readSecretFileChecked(filePath);
  try {
    const val = raw.toString("utf8").trim();
    return val.length > 0 ? val : null;
  } finally {
    zeroBuffer(raw);
  }
}

function writeSecretString(filePath: string, value: string): void {
  const buf = Buffer.from(`${value.trim()}\n`, "utf8");
  try {
    atomicWriteSecretFile(filePath, buf);
  } finally {
    zeroBuffer(buf);
  }
}

function deleteSecretIfPresent(filePath: string): void {
  if (!fs.existsSync(filePath)) return;
  try {
    secureDeleteFile(filePath);
  } catch {
    fs.rmSync(filePath, { force: true });
  }
}

/**
 * Optional Ring-2 Silan Connect coordinator:
 * - Zero cloud calls and zero tunnel processes until explicitly linked by the human owner.
 * - Stores all private keys, environment credentials, and tunnel tokens in `0600` secret files.
 * - Verifies inbound `relay.silan.io` health & mint-credential EdDSA proofs with jti anti-replay.
 */
export class CloudConnectService {
  private readonly statePath: string;
  private readonly privateKeyPath: string;
  private readonly envCredentialPath: string;
  private readonly tunnelTokenPath: string;
  private readonly getLocalOrigin: () => { readonly host: string; readonly port: number };
  private readonly serverVersion: string;
  private readonly defaultClerkClientId: string | null;
  private readonly fetchFn: CloudConnectFetch;
  private readonly nowMs: () => number;
  private readonly supervisor: ManagedCloudflaredSupervisor;
  private readonly replayGuard = new JtiReplayGuard(1024);
  private readonly deviceFlows = new Map<string, PendingDeviceAuthFlow>();
  private readonly bootstrapCreds = new Map<string, CloudBootstrapCredentialEntry>();

  private state: PersistedCloudConnectState;
  private lastCheckedAtMs: number | null = null;
  private lastError: string | null = null;

  constructor(opts: CloudConnectServiceOptions) {
    this.statePath = path.join(opts.dataDir, "cloud-connect.json");
    const secretSubdir = path.join(opts.secretsDir, "cloud-connect");
    this.privateKeyPath = path.join(secretSubdir, "env.ed25519.pkcs8");
    this.envCredentialPath = path.join(secretSubdir, "env.credential");
    this.tunnelTokenPath = path.join(secretSubdir, "tunnel.token");
    this.getLocalOrigin = opts.getLocalOrigin;
    this.serverVersion = opts.serverVersion;
    this.defaultClerkClientId =
      opts.defaultClerkClientId?.trim() ||
      process.env.SILAN_CLERK_OAUTH_CLIENT_ID?.trim() ||
      null;
    this.fetchFn = opts.fetchFn ?? globalThis.fetch;
    this.nowMs = opts.nowMs ?? (() => Date.now());
    this.supervisor = new ManagedCloudflaredSupervisor({
      secretsDir: opts.secretsDir,
      binaryPath: opts.cloudflaredBinaryPath,
      spawnFn: opts.spawnFn,
    });
    this.state = this.loadOrInitState(
      opts.defaultRelayUrl ?? process.env.SILAN_CLOUD_RELAY_URL ?? DEFAULT_CLOUD_RELAY_URL,
      opts.defaultClerkIssuer ?? process.env.SILAN_CLERK_ISSUER ?? DEFAULT_CLOUD_CLERK_ISSUER,
    );
  }

  private loadOrInitState(defaultRelayUrl: string, defaultClerkIssuer: string): PersistedCloudConnectState {
    if (fs.existsSync(this.statePath) && fs.existsSync(this.privateKeyPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.statePath, "utf8")) as Partial<PersistedCloudConnectState>;
        if (
          parsed.schemaVersion === 1 &&
          typeof parsed.environmentId === "string" &&
          parsed.environmentId.length > 0 &&
          typeof parsed.environmentPublicKeyPem === "string" &&
          parsed.environmentPublicKeyPem.includes("PUBLIC KEY")
        ) {
          return {
            schemaVersion: 1,
            environmentId: parsed.environmentId,
            environmentLabel: typeof parsed.environmentLabel === "string" && parsed.environmentLabel.trim()
              ? parsed.environmentLabel
              : defaultHostLabel(),
            environmentPublicKeyPem: parsed.environmentPublicKeyPem,
            relayUrl: typeof parsed.relayUrl === "string" && parsed.relayUrl.trim()
              ? normalizeBaseUrl(parsed.relayUrl)
              : normalizeBaseUrl(defaultRelayUrl),
            relayIssuer: typeof parsed.relayIssuer === "string" ? parsed.relayIssuer : null,
            clerkIssuer: typeof parsed.clerkIssuer === "string" && parsed.clerkIssuer.trim()
              ? normalizeBaseUrl(parsed.clerkIssuer)
              : normalizeBaseUrl(defaultClerkIssuer),
            linked: parsed.linked === true,
            cloudUserId: typeof parsed.cloudUserId === "string" ? parsed.cloudUserId : null,
            endpoint: parsed.endpoint ?? null,
            tunnelId: typeof parsed.tunnelId === "string" ? parsed.tunnelId : null,
            tunnelName: typeof parsed.tunnelName === "string" ? parsed.tunnelName : null,
            cloudMintPublicKey: typeof parsed.cloudMintPublicKey === "string" ? parsed.cloudMintPublicKey : null,
            linkedAtMs: typeof parsed.linkedAtMs === "number" ? parsed.linkedAtMs : null,
          };
        }
      } catch {
        // Re-initialize cleanly below if metadata was corrupt
      }
    }

    const pair = generateEnvironmentEd25519KeyPair();
    writeSecretString(this.privateKeyPath, pair.privateKeyPem);
    const fresh: PersistedCloudConnectState = {
      schemaVersion: 1,
      environmentId: `env_${crypto.randomBytes(12).toString("hex")}`,
      environmentLabel: defaultHostLabel(),
      environmentPublicKeyPem: pair.publicKeyPem,
      relayUrl: normalizeBaseUrl(defaultRelayUrl),
      relayIssuer: null,
      clerkIssuer: normalizeBaseUrl(defaultClerkIssuer),
      linked: false,
      cloudUserId: null,
      endpoint: null,
      tunnelId: null,
      tunnelName: null,
      cloudMintPublicKey: null,
      linkedAtMs: null,
    };
    this.saveState(fresh);
    return fresh;
  }

  private saveState(next: PersistedCloudConnectState): void {
    this.state = next;
    const tmp = `${this.statePath}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, this.statePath);
    try {
      fs.chmodSync(this.statePath, 0o600);
    } catch {
      // ignore on non-POSIX
    }
  }

  private readPrivateKeyPem(): string {
    const key = readSecretStringIfPresent(this.privateKeyPath);
    if (!key) {
      throw new CloudConnectError("missing_environment_key", "Environment signing key is missing", 500);
    }
    return key;
  }

  private buildDescriptor(): RelayEnvironmentDescriptor {
    return buildEnvironmentDescriptor({
      environmentId: this.state.environmentId,
      label: this.state.environmentLabel,
      serverVersion: this.serverVersion,
    });
  }

  private pruneFlows(): void {
    const now = this.nowMs();
    for (const [id, flow] of this.deviceFlows) {
      if (now >= flow.expiresAtMs) this.deviceFlows.delete(id);
    }
  }

  private pruneBootstrapCreds(): void {
    const now = this.nowMs();
    for (const [cred, entry] of this.bootstrapCreds) {
      if (now >= entry.expiresAtMs) this.bootstrapCreds.delete(cred);
    }
  }

  private resolveClerkToken(input: { readonly clerkToken?: string; readonly deviceAuthFlowId?: string }): string {
    if (input.clerkToken && input.clerkToken.trim().length > 0) {
      return input.clerkToken.trim();
    }
    this.pruneFlows();
    if (input.deviceAuthFlowId) {
      const flow = this.deviceFlows.get(input.deviceAuthFlowId);
      if (flow?.accessToken) return flow.accessToken;
    }
    for (const flow of this.deviceFlows.values()) {
      if (flow.accessToken) return flow.accessToken;
    }
    throw new CloudConnectError(
      "missing_clerk_token",
      "Provide a Clerk bearer token or complete Clerk device authorization first",
      400,
    );
  }

  getDynamicAllowedOrigins(): string[] {
    if (!this.state.linked) return [];
    const origins = new Set<string>([DEFAULT_CLOUD_APP_ORIGIN]);
    if (this.state.endpoint?.httpBaseUrl) {
      try {
        origins.add(new URL(this.state.endpoint.httpBaseUrl).origin);
      } catch {
        // ignore invalid stored URL
      }
    }
    return [...origins];
  }

  getStatus(): CloudConnectStatusResponse {
    this.pruneFlows();
    const sup = this.supervisor.getState();
    let pendingDeviceAuthFlowId: string | null = null;
    let hasAuthorizedDeviceToken = false;
    for (const flow of this.deviceFlows.values()) {
      pendingDeviceAuthFlowId = flow.flowId;
      if (flow.accessToken) hasAuthorizedDeviceToken = true;
    }
    return {
      linked: this.state.linked,
      relayUrl: this.state.relayUrl,
      clerkIssuer: this.state.clerkIssuer,
      clerkClientIdConfigured: this.defaultClerkClientId !== null,
      environmentId: this.state.environmentId,
      environmentLabel: this.state.environmentLabel,
      environmentPublicKeyPem: this.state.environmentPublicKeyPem,
      cloudUserId: this.state.cloudUserId,
      endpoint: this.state.endpoint,
      tunnelStatus: sup.status,
      tunnelId: this.state.tunnelId,
      tunnelName: this.state.tunnelName,
      tunnelBinaryFound: this.supervisor.getBinaryPath() !== null,
      lastCheckedAtMs: this.lastCheckedAtMs,
      lastError: sup.lastError ?? this.lastError,
      allowedCloudOrigins: this.getDynamicAllowedOrigins(),
      pendingDeviceAuthFlowId,
      hasAuthorizedDeviceToken,
    };
  }

  async probe(req: CloudConnectProbeRequest = {}): Promise<CloudConnectProbeResponse> {
    const res = await probeCloudConnectConnectivity({
      relayUrl: req.relayUrl ?? this.state.relayUrl,
      clerkIssuer: req.clerkIssuer ?? this.state.clerkIssuer,
      cloudflaredBin: this.supervisor.getBinaryPath() ?? undefined,
      fetchFn: this.fetchFn,
      nowMs: this.nowMs,
    });
    this.lastCheckedAtMs = res.checkedAtMs;
    this.lastError = res.errors.length > 0 ? res.errors[0]! : null;
    return res;
  }

  async startDeviceAuth(req: CloudConnectDeviceAuthStartRequest = {}): Promise<CloudConnectDeviceAuthStartResponse> {
    this.pruneFlows();
    const clientId = req.clientId?.trim() || this.defaultClerkClientId;
    if (!clientId) {
      throw new CloudConnectError(
        "clerk_client_id_missing",
        "Clerk OAuth client ID is not configured (set SILAN_CLERK_OAUTH_CLIENT_ID or pass clientId)",
        400,
      );
    }
    const clerkIssuer = normalizeBaseUrl(req.clerkIssuer ?? this.state.clerkIssuer);
    const started = await startClerkDeviceAuthorization({
      clerkIssuer,
      clientId,
      scope: req.scope,
      fetchFn: this.fetchFn,
    });
    const flowId = `cflow_${crypto.randomBytes(12).toString("hex")}`;
    const expiresAtMs = this.nowMs() + started.expiresIn * 1000;
    while (this.deviceFlows.size >= MAX_DEVICE_AUTH_FLOWS) {
      const oldest = this.deviceFlows.keys().next().value;
      if (oldest === undefined) break;
      this.deviceFlows.delete(oldest);
    }
    this.deviceFlows.set(flowId, {
      flowId,
      clerkIssuer,
      clientId,
      deviceCode: started.deviceCode,
      expiresAtMs,
      accessToken: null,
    });
    return {
      flowId,
      userCode: started.userCode,
      verificationUri: started.verificationUri,
      verificationUriComplete: started.verificationUriComplete,
      expiresAtMs,
      intervalSec: started.interval,
    };
  }

  async pollDeviceAuth(flowId: string): Promise<CloudConnectDeviceAuthPollResponse> {
    this.pruneFlows();
    const flow = this.deviceFlows.get(flowId);
    if (!flow) {
      return { flowId, status: "expired", readyToLink: false, error: "Device authorization flow expired or unknown" };
    }
    if (flow.accessToken) {
      return { flowId, status: "authorized", readyToLink: true, error: null };
    }
    const polled = await pollClerkDeviceToken({
      clerkIssuer: flow.clerkIssuer,
      clientId: flow.clientId,
      deviceCode: flow.deviceCode,
      fetchFn: this.fetchFn,
    });
    if (polled.status === "authorized") {
      flow.accessToken = polled.accessToken;
      return { flowId, status: "authorized", readyToLink: true, error: null };
    }
    if (polled.status === "expired" || polled.status === "denied") {
      this.deviceFlows.delete(flowId);
      return { flowId, status: polled.status, readyToLink: false, error: polled.error };
    }
    return { flowId, status: polled.status, readyToLink: false, error: null };
  }

  async link(req: CloudConnectLinkRequest): Promise<CloudConnectStatusResponse> {
    const clerkToken = this.resolveClerkToken(req);
    const relayUrl = normalizeBaseUrl(req.relayUrl ?? this.state.relayUrl);
    const clerkIssuer = normalizeBaseUrl(req.clerkIssuer ?? this.state.clerkIssuer);
    const label = req.environmentLabel?.trim() || this.state.environmentLabel;
    const managedTunnelsEnabled = req.managedTunnelsEnabled ?? true;
    const notificationsEnabled = req.notificationsEnabled ?? false;
    const liveActivitiesEnabled = req.liveActivitiesEnabled ?? false;

    const local = this.getLocalOrigin();
    const localHttpHost = local.host === "0.0.0.0" || local.host === "::" ? "127.0.0.1" : local.host;
    const localHttpPort = local.port;
    const origin = { localHttpHost, localHttpPort };

    const client = new RelayControlPlaneClient(relayUrl, this.fetchFn);
    const { challenge } = await client.createLinkChallenge(clerkToken, {
      notificationsEnabled,
      liveActivitiesEnabled,
      managedTunnelsEnabled,
    });

    const nowSec = Math.floor(this.nowMs() / 1000);
    const descriptor = buildEnvironmentDescriptor({
      environmentId: this.state.environmentId,
      label,
      serverVersion: this.serverVersion,
    });
    const endpointForProof: CloudConnectManagedEndpoint = req.manualEndpoint ?? {
      httpBaseUrl: `https://${this.state.environmentId}.silan.io`,
      wsBaseUrl: `wss://${this.state.environmentId}.silan.io`,
      providerKind: managedTunnelsEnabled ? "cloudflare_tunnel" : "manual",
    };
    const scopes: Array<"agent_activity_notifications" | "managed_tunnels"> = [];
    if (managedTunnelsEnabled) scopes.push("managed_tunnels");
    if (notificationsEnabled || liveActivitiesEnabled) scopes.push("agent_activity_notifications");

    const proof = signRelayEdDsaJwt({
      privateKeyPem: this.readPrivateKeyPem(),
      typ: RELAY_LINK_PROOF_TYP,
      payload: {
        iss: `t3-env:${this.state.environmentId}`,
        aud: relayUrl,
        sub: this.state.environmentId,
        jti: crypto.randomUUID(),
        iat: nowSec,
        exp: nowSec + 300,
        challenge,
        descriptor,
        environmentId: this.state.environmentId,
        environmentPublicKey: this.state.environmentPublicKeyPem,
        endpoint: endpointForProof,
        origin,
        scopes,
      },
    });

    const linked = await client.linkEnvironment(clerkToken, {
      proof,
      notificationsEnabled,
      liveActivitiesEnabled,
      managedTunnelsEnabled,
      deviceId: req.deviceId,
    });

    writeSecretString(this.envCredentialPath, linked.environmentCredential);
    if (linked.endpointRuntime?.connectorToken) {
      writeSecretString(this.tunnelTokenPath, linked.endpointRuntime.connectorToken);
    }

    this.saveState({
      ...this.state,
      environmentLabel: label,
      relayUrl,
      relayIssuer: normalizeBaseUrl(linked.relayIssuer),
      clerkIssuer,
      linked: true,
      cloudUserId: linked.cloudUserId,
      endpoint: linked.endpoint,
      tunnelId: linked.endpointRuntime?.tunnelId ?? null,
      tunnelName: linked.endpointRuntime?.tunnelName ?? null,
      cloudMintPublicKey: linked.cloudMintPublicKey,
      linkedAtMs: this.nowMs(),
    });
    this.lastError = null;

    if (req.startTunnel !== false && linked.endpointRuntime?.connectorToken) {
      try {
        await this.supervisor.start(linked.endpointRuntime.connectorToken);
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : String(err);
      }
    }

    return this.getStatus();
  }

  async listEnvironments(input: { readonly clerkToken?: string; readonly deviceAuthFlowId?: string }): Promise<CloudConnectEnvironmentsResponse> {
    const clerkToken = this.resolveClerkToken(input);
    const client = new RelayControlPlaneClient(this.state.relayUrl, this.fetchFn);
    const environments = await client.listEnvironments(clerkToken);
    return { relayUrl: this.state.relayUrl, environments };
  }

  async startTunnel(): Promise<CloudConnectStatusResponse> {
    if (!this.state.linked) {
      throw new CloudConnectError("not_linked", "Silan Connect is not linked to a cloud account", 409);
    }
    let connectorToken = readSecretStringIfPresent(this.tunnelTokenPath);
    if (!connectorToken) {
      const envCred = readSecretStringIfPresent(this.envCredentialPath);
      if (envCred && this.state.cloudUserId) {
        const local = this.getLocalOrigin();
        const origin = {
          localHttpHost: local.host === "0.0.0.0" || local.host === "::" ? "127.0.0.1" : local.host,
          localHttpPort: local.port,
        };
        const nowSec = Math.floor(this.nowMs() / 1000);
        const relayIssuer = this.state.relayIssuer ?? this.state.relayUrl;
        const proof = signRelayEdDsaJwt({
          privateKeyPem: this.readPrivateKeyPem(),
          typ: RELAY_MANAGED_TUNNEL_RECOVERY_TYP,
          payload: {
            iss: `t3-env:${this.state.environmentId}`,
            aud: relayIssuer,
            sub: this.state.environmentId,
            jti: crypto.randomUUID(),
            iat: nowSec,
            exp: nowSec + 300,
            action: "recover",
            environmentId: this.state.environmentId,
            cloudUserId: this.state.cloudUserId,
            origin,
          },
        });
        const client = new RelayControlPlaneClient(this.state.relayUrl, this.fetchFn);
        const recovered = await client.recoverManagedTunnel({
          environmentId: this.state.environmentId,
          environmentCredential: envCred,
          cloudUserId: this.state.cloudUserId,
          origin,
          proof,
        });
        const recoveredToken = recovered.endpointRuntime.connectorToken;
        connectorToken = recoveredToken;
        writeSecretString(this.tunnelTokenPath, recoveredToken);
        this.saveState({
          ...this.state,
          endpoint: recovered.endpoint,
          tunnelId: recovered.endpointRuntime.tunnelId,
          tunnelName: recovered.endpointRuntime.tunnelName,
        });
      }
    }
    if (!connectorToken) {
      throw new CloudConnectError("missing_tunnel_token", "No Cloudflare tunnel connector token is available", 409);
    }
    await this.supervisor.start(connectorToken);
    this.lastError = null;
    return this.getStatus();
  }

  async stopTunnel(): Promise<CloudConnectStatusResponse> {
    await this.supervisor.stop({ eraseTokenFile: false });
    return this.getStatus();
  }

  async unlink(req: CloudConnectUnlinkRequest = {}): Promise<CloudConnectStatusResponse> {
    if (this.state.linked && !req.localOnly) {
      let token: string | null = null;
      try {
        token = this.resolveClerkToken(req);
      } catch {
        token = null;
      }
      if (token) {
        const client = new RelayControlPlaneClient(this.state.relayUrl, this.fetchFn);
        await client.unlinkEnvironment(token, this.state.environmentId).catch(() => {});
      }
    }
    await this.supervisor.stop({ eraseTokenFile: true });
    deleteSecretIfPresent(this.envCredentialPath);
    deleteSecretIfPresent(this.tunnelTokenPath);
    this.bootstrapCreds.clear();
    this.deviceFlows.clear();
    this.replayGuard.clear();
    this.lastError = null;
    this.saveState({
      ...this.state,
      linked: false,
      cloudUserId: null,
      endpoint: null,
      tunnelId: null,
      tunnelName: null,
      cloudMintPublicKey: null,
      relayIssuer: null,
      linkedAtMs: null,
    });
    return this.getStatus();
  }

  /**
   * Inbound Cloudflare Relay callback: `POST /api/t3-connect/health`.
   * Cryptographically verifies the Relay's EdDSA proof using the pinned `cloudMintPublicKey`.
   */
  handleRelayHealthCallback(proofToken: string): {
    readonly environmentId: string;
    readonly status: "online";
    readonly descriptor: RelayEnvironmentDescriptor;
    readonly checkedAt: string;
    readonly proof: string;
  } {
    if (!this.state.linked || !this.state.cloudMintPublicKey || !this.state.cloudUserId) {
      throw new CloudConnectError("cloud_connect_not_linked", "Environment is not linked to Silan Connect", 503);
    }
    const relayIssuer = this.state.relayIssuer ?? this.state.relayUrl;
    const claims = verifyRelayEdDsaJwt({
      token: proofToken,
      publicKeyPem: this.state.cloudMintPublicKey,
      expectedTyp: RELAY_HEALTH_REQUEST_TYP,
      expectedIssuer: relayIssuer,
      expectedAudience: `t3-env:${this.state.environmentId}`,
      nowMs: this.nowMs(),
      replayCache: this.replayGuard,
    });
    if (claims.sub !== this.state.cloudUserId || claims.environmentId !== this.state.environmentId) {
      throw new CloudConnectError("health_claim_mismatch", "Relay health claim subject/environment mismatch", 401);
    }
    const nonce = typeof claims.nonce === "string" && claims.nonce.trim() ? claims.nonce.trim() : "";
    const scopes = Array.isArray(claims.scope) ? claims.scope : [];
    if (!nonce || !scopes.includes("environment:status")) {
      throw new CloudConnectError("health_scope_invalid", "Relay health proof missing nonce or environment:status scope", 401);
    }

    const nowMs = this.nowMs();
    const nowSec = Math.floor(nowMs / 1000);
    const checkedAt = new Date(nowMs).toISOString();
    const descriptor = this.buildDescriptor();
    const proof = signRelayEdDsaJwt({
      privateKeyPem: this.readPrivateKeyPem(),
      typ: RELAY_HEALTH_RESPONSE_TYP,
      payload: {
        iss: `t3-env:${this.state.environmentId}`,
        aud: relayIssuer,
        sub: this.state.environmentId,
        jti: crypto.randomUUID(),
        iat: nowSec,
        exp: nowSec + 120,
        environmentId: this.state.environmentId,
        requestNonce: nonce,
        status: "online",
        descriptor,
        checkedAt,
      },
    });
    return {
      environmentId: this.state.environmentId,
      status: "online",
      descriptor,
      checkedAt,
      proof,
    };
  }

  /**
   * Inbound Cloudflare Relay callback: `POST /api/t3-connect/mint-credential`.
   * Verifies the Relay's signed mint proof and issues a short-lived single-use bootstrap credential
   * accepted by `POST /api/auth/session` to establish a standard `silan_session` HttpOnly cookie.
   */
  handleRelayMintCallback(proofToken: string): {
    readonly credential: string;
    readonly expiresAt: string;
    readonly proof: string;
  } {
    if (!this.state.linked || !this.state.cloudMintPublicKey || !this.state.cloudUserId) {
      throw new CloudConnectError("cloud_connect_not_linked", "Environment is not linked to Silan Connect", 503);
    }
    const relayIssuer = this.state.relayIssuer ?? this.state.relayUrl;
    const claims = verifyRelayEdDsaJwt({
      token: proofToken,
      publicKeyPem: this.state.cloudMintPublicKey,
      expectedTyp: RELAY_MINT_REQUEST_TYP,
      expectedIssuer: relayIssuer,
      expectedAudience: `t3-env:${this.state.environmentId}`,
      nowMs: this.nowMs(),
      replayCache: this.replayGuard,
    });
    if (claims.sub !== this.state.cloudUserId || claims.environmentId !== this.state.environmentId) {
      throw new CloudConnectError("mint_claim_mismatch", "Relay mint claim subject/environment mismatch", 401);
    }
    const nonce = typeof claims.nonce === "string" && claims.nonce.trim() ? claims.nonce.trim() : "";
    const thumbprint =
      typeof claims.clientProofKeyThumbprint === "string" && claims.clientProofKeyThumbprint.trim()
        ? claims.clientProofKeyThumbprint.trim()
        : "";
    const cnf = claims.cnf && typeof claims.cnf === "object" ? (claims.cnf as Record<string, unknown>) : null;
    const scopes = Array.isArray(claims.scope) ? claims.scope : [];
    if (!nonce || !thumbprint || cnf?.jkt !== thumbprint || !scopes.includes("environment:connect")) {
      throw new CloudConnectError("mint_claim_invalid", "Relay mint proof missing required cnf/scope/nonce claims", 401);
    }

    this.pruneBootstrapCreds();
    while (this.bootstrapCreds.size >= MAX_CLOUD_BOOTSTRAP_CREDS) {
      const oldest = this.bootstrapCreds.keys().next().value;
      if (oldest === undefined) break;
      this.bootstrapCreds.delete(oldest);
    }

    const nowMs = this.nowMs();
    const expiresAtMs = nowMs + CLOUD_BOOTSTRAP_TTL_MS;
    const credential = `slnc_${crypto.randomBytes(32).toString("hex")}`;
    this.bootstrapCreds.set(credential, {
      cloudUserId: this.state.cloudUserId,
      clientProofKeyThumbprint: thumbprint,
      expiresAtMs,
    });

    const nowSec = Math.floor(nowMs / 1000);
    const proof = signRelayEdDsaJwt({
      privateKeyPem: this.readPrivateKeyPem(),
      typ: RELAY_MINT_RESPONSE_TYP,
      payload: {
        iss: `t3-env:${this.state.environmentId}`,
        aud: relayIssuer,
        sub: this.state.environmentId,
        jti: crypto.randomUUID(),
        iat: nowSec,
        exp: nowSec + 120,
        environmentId: this.state.environmentId,
        clientProofKeyThumbprint: thumbprint,
        requestNonce: nonce,
        credential,
      },
    });
    return {
      credential,
      expiresAt: new Date(expiresAtMs).toISOString(),
      proof,
    };
  }

  /**
   * Atomically verifies and consumes a single-use cloud bootstrap credential (`slnc_*`)
   * during `POST /api/auth/session`.
   */
  consumeBootstrapCredential(candidateToken: string): DaemonAuthContext | null {
    if (!candidateToken.startsWith("slnc_")) return null;
    this.pruneBootstrapCreds();
    const entry = this.bootstrapCreds.get(candidateToken);
    if (!entry) return null;
    this.bootstrapCreds.delete(candidateToken);
    if (this.nowMs() >= entry.expiresAtMs) return null;
    return {
      ok: true,
      principal: `cloud-connect:${entry.cloudUserId}`,
      isHuman: true,
      authMethod: "header",
    };
  }

  async close(): Promise<void> {
    await this.supervisor.stop({ eraseTokenFile: false });
    this.bootstrapCreds.clear();
    this.deviceFlows.clear();
    this.replayGuard.clear();
  }
}
