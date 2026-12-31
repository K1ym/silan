import assert from "node:assert/strict";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { ChildProcess } from "node:child_process";
import { createDaemon } from "../apps/daemon/src/index.ts";
import {
  generateEnvironmentEd25519KeyPair,
  RELAY_HEALTH_REQUEST_TYP,
  RELAY_HEALTH_RESPONSE_TYP,
  RELAY_LINK_PROOF_TYP,
  RELAY_MINT_REQUEST_TYP,
  RELAY_MINT_RESPONSE_TYP,
  signRelayEdDsaJwt,
  verifyRelayEdDsaJwt,
} from "../packages/ports/src/cloud/index.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createFakeCloudflaredSpawner() {
  const launches: Array<{ command: string; args: readonly string[]; tokenFileContent: string }> = [];
  const children: Array<{ proc: ChildProcess; killedWith: string[] }> = [];
  const spawnFn = (command: string, args: readonly string[]): ChildProcess => {
    const tokenIdx = args.indexOf("--token-file");
    assert.ok(tokenIdx >= 0 && args[tokenIdx + 1], "cloudflared must pass token via --token-file, never argv");
    assert.equal(args.includes("--token"), false, "cloudflared must never expose raw --token on argv");
    const tokenFile = args[tokenIdx + 1]!;
    const st = fs.statSync(tokenFile);
    assert.equal(st.mode & 0o777, 0o600, "tunnel token file must be chmod 0600");
    const tokenFileContent = fs.readFileSync(tokenFile, "utf8").trim();
    launches.push({ command, args, tokenFileContent });

    const emitter = new EventEmitter() as EventEmitter & {
      pid: number;
      exitCode: number | null;
      killed: boolean;
      stderr: EventEmitter;
      kill: (sig?: string) => boolean;
    };
    emitter.pid = 90000 + launches.length;
    emitter.exitCode = null;
    emitter.killed = false;
    emitter.stderr = new EventEmitter();
    const record = { proc: emitter as unknown as ChildProcess, killedWith: [] as string[] };
    emitter.kill = (sig = "SIGTERM") => {
      record.killedWith.push(sig);
      emitter.killed = true;
      emitter.exitCode = 0;
      emitter.emit("exit", 0, sig);
      return true;
    };
    children.push(record);
    return emitter as unknown as ChildProcess;
  };
  return { spawnFn, launches, children };
}

test("CLOUD-CONNECT-1: Optional Silan Connect (Clerk Device Flow + Relay Link + Tunnel + Inbound Health/Mint + Cookie Login + Unlink)", async () => {
  const dataDir = makeTempDir("silan-cloud-connect-");
  const fakeBin = path.join(dataDir, "fake-cloudflared");
  fs.writeFileSync(fakeBin, "#!/bin/sh\nexit 0\n", { mode: 0o755 });

  const relayMintKeys = generateEnvironmentEd25519KeyPair();
  const fakeSpawner = createFakeCloudflaredSpawner();

  let devicePollCount = 0;
  let capturedLinkProofEnvPubKey = "";
  let capturedEnvironmentId = "";
  let unlinkedOnRelay = false;
  let mockBaseUrl = "";

  const mockServer = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const chunks: Buffer[] = [];
    for await (const ch of req) chunks.push(Buffer.isBuffer(ch) ? ch : Buffer.from(ch));
    const bodyText = Buffer.concat(chunks).toString("utf8");

    const sendJson = (status: number, body: unknown) => {
      res.statusCode = status;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(body));
    };

    if (req.method === "GET" && url.pathname === "/health") {
      return sendJson(200, { ok: true, service: "relay" });
    }
    if (req.method === "GET" && url.pathname === "/openapi.json") {
      return sendJson(200, { openapi: "3.1.0", paths: { "/health": {} } });
    }
    if (req.method === "GET" && url.pathname === "/.well-known/openid-configuration") {
      return sendJson(200, {
        issuer: mockBaseUrl,
        authorization_endpoint: `${mockBaseUrl}/oauth/authorize`,
        token_endpoint: `${mockBaseUrl}/oauth/token`,
        device_authorization_endpoint: `${mockBaseUrl}/oauth/device_authorization`,
        jwks_uri: `${mockBaseUrl}/.well-known/jwks.json`,
      });
    }
    if (req.method === "GET" && url.pathname === "/.well-known/jwks.json") {
      return sendJson(200, { keys: [{ kty: "RSA", kid: "test-key" }] });
    }
    if (req.method === "POST" && url.pathname === "/oauth/device_authorization") {
      return sendJson(200, {
        device_code: "dev_code_123",
        user_code: "ABCD-EFGH",
        verification_uri: `${mockBaseUrl}/verify`,
        verification_uri_complete: `${mockBaseUrl}/verify?code=ABCD-EFGH`,
        expires_in: 600,
        interval: 2,
      });
    }
    if (req.method === "POST" && url.pathname === "/oauth/token") {
      devicePollCount += 1;
      if (devicePollCount === 1) {
        return sendJson(400, { error: "authorization_pending" });
      }
      return sendJson(200, {
        access_token: "clerk_access_tok_test_123456",
        id_token: "clerk_id_tok_test",
        token_type: "Bearer",
      });
    }
    if (req.method === "POST" && url.pathname === "/v1/client/environment-link-challenges") {
      assert.equal(req.headers.authorization, "Bearer clerk_access_tok_test_123456");
      return sendJson(200, {
        challenge: "chal_test_nonce_999",
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
      });
    }
    if (req.method === "POST" && url.pathname === "/v1/client/environment-links") {
      assert.equal(req.headers.authorization, "Bearer clerk_access_tok_test_123456");
      const body = JSON.parse(bodyText) as { proof: string };
      const parts = body.proof.split(".");
      const unverified = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")) as Record<string, unknown>;
      capturedLinkProofEnvPubKey = String(unverified.environmentPublicKey);
      capturedEnvironmentId = String(unverified.environmentId);
      const verified = verifyRelayEdDsaJwt({
        token: body.proof,
        publicKeyPem: capturedLinkProofEnvPubKey,
        expectedTyp: RELAY_LINK_PROOF_TYP,
        expectedIssuer: `t3-env:${capturedEnvironmentId}`,
        expectedAudience: mockBaseUrl,
      });
      assert.equal(verified.challenge, "chal_test_nonce_999");
      return sendJson(200, {
        ok: true,
        cloudUserId: "user_clerk_001",
        environmentId: capturedEnvironmentId,
        endpoint: {
          httpBaseUrl: "https://prod-abc123.silan.io",
          wsBaseUrl: "wss://prod-abc123.silan.io",
          providerKind: "cloudflare_tunnel",
        },
        endpointRuntime: {
          providerKind: "cloudflare_tunnel",
          connectorToken: "cf_tunnel_connector_secret_token_xyz",
          tunnelId: "tun_123456",
          tunnelName: "prod-abc123",
        },
        relayIssuer: mockBaseUrl,
        environmentCredential: "env_cred_secret_abc",
        cloudMintPublicKey: relayMintKeys.publicKeyPem,
      });
    }
    if (req.method === "GET" && url.pathname === "/v1/environments") {
      assert.equal(req.headers.authorization, "Bearer clerk_access_tok_test_123456");
      return sendJson(200, {
        environments: [
          {
            environmentId: capturedEnvironmentId,
            label: "Lev Primary",
            endpoint: {
              httpBaseUrl: "https://prod-abc123.silan.io",
              wsBaseUrl: "wss://prod-abc123.silan.io",
              providerKind: "cloudflare_tunnel",
            },
            linkedAt: new Date().toISOString(),
          },
        ],
      });
    }
    if (req.method === "DELETE" && url.pathname.startsWith("/v1/client/environment-links/")) {
      unlinkedOnRelay = true;
      return sendJson(200, { ok: true });
    }
    return sendJson(404, { error: "NotFound" });
  });

  await new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", () => resolve()));
  const mockPort = (mockServer.address() as AddressInfo).port;
  mockBaseUrl = `http://127.0.0.1:${mockPort}`;

  const adminToken = "silan-local-admin-token-0123456789";
  const daemon = await createDaemon({
    host: "127.0.0.1",
    port: 0,
    dataDir,
    authToken: adminToken,
    trustedProxies: true,
    cloudConnect: {
      defaultRelayUrl: mockBaseUrl,
      defaultClerkIssuer: mockBaseUrl,
      defaultClerkClientId: "oauth_client_test_silan",
      cloudflaredBinaryPath: fakeBin,
      spawnFn: fakeSpawner.spawnFn,
    },
  });

  try {
    const authHeaders = { Authorization: `Bearer ${adminToken}`, "Content-Type": "application/json" };

    // 1. Local-only default: unlinked callbacks fail closed (503) and local /health works offline
    const unlinkedCb = await fetch(`${daemon.url}/api/t3-connect/health`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ proof: "dummy" }),
    });
    assert.equal(unlinkedCb.status, 503);

    // Public unauthenticated /api/auth/methods reveals ONLY non-secret capabilities (zero env/user IDs)
    const methodsBeforeRaw = await fetch(`${daemon.url}/api/auth/methods`).then((r) => r.text());
    assert.equal(methodsBeforeRaw.includes("env_"), false);
    const methodsBefore = JSON.parse(methodsBeforeRaw);
    assert.equal(methodsBefore.localToken, true);
    assert.equal(methodsBefore.cloudConnect.available, true);
    assert.equal(methodsBefore.cloudConnect.linked, false);

    const apiHealthBefore = await fetch(`${daemon.url}/api/health`, { headers: authHeaders }).then((r) => r.json());
    assert.equal(apiHealthBefore.capabilities.cloudConnect, true);
    assert.equal(apiHealthBefore.capabilities.cloudConnectLinked, false);

    // 2. Live connectivity probe
    const probeRes = await fetch(`${daemon.url}/api/cloud-connect/probe`, {
      method: "POST",
      headers: authHeaders,
      body: "{}",
    });
    assert.equal(probeRes.status, 200);
    const probeJson = await probeRes.json();
    assert.equal(probeJson.ok, true);
    assert.equal(probeJson.relayHealthy, true);
    assert.equal(probeJson.clerkOidcReachable, true);
    assert.equal(probeJson.clerkJwksReachable, true);
    assert.equal(probeJson.tunnelBinaryFound, true);

    // 3. Clerk RFC 8628 Device Flow (pending -> authorized; access_token never returned to HTTP)
    const startFlowRes = await fetch(`${daemon.url}/api/cloud-connect/device-auth/start`, {
      method: "POST",
      headers: authHeaders,
      body: "{}",
    });
    assert.equal(startFlowRes.status, 200);
    const flow = await startFlowRes.json();
    assert.equal(flow.userCode, "ABCD-EFGH");

    const poll1 = await fetch(`${daemon.url}/api/cloud-connect/device-auth/poll`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ flowId: flow.flowId }),
    }).then((r) => r.json());
    assert.equal(poll1.status, "pending");
    assert.equal(poll1.readyToLink, false);

    const poll2Raw = await fetch(`${daemon.url}/api/cloud-connect/device-auth/poll`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ flowId: flow.flowId }),
    }).then((r) => r.text());
    assert.equal(poll2Raw.includes("clerk_access_tok"), false, "access_token must never leak over HTTP");
    const poll2 = JSON.parse(poll2Raw);
    assert.equal(poll2.status, "authorized");
    assert.equal(poll2.readyToLink, true);

    // 4. Link environment & verify managed cloudflared launch via 0600 --token-file
    const linkRes = await fetch(`${daemon.url}/api/cloud-connect/link`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        deviceAuthFlowId: flow.flowId,
        environmentLabel: "Lev Primary",
        managedTunnelsEnabled: true,
        startTunnel: true,
      }),
    });
    assert.equal(linkRes.status, 200);
    const linkText = await linkRes.text();
    assert.equal(linkText.includes("cf_tunnel_connector_secret"), false);
    assert.equal(linkText.includes("env_cred_secret"), false);
    const linkStatus = JSON.parse(linkText);
    assert.equal(linkStatus.linked, true);
    assert.equal(linkStatus.cloudUserId, "user_clerk_001");
    assert.equal(linkStatus.endpoint.httpBaseUrl, "https://prod-abc123.silan.io");
    assert.equal(linkStatus.tunnelStatus, "running");
    assert.equal(fakeSpawner.launches.length, 1);
    assert.equal(fakeSpawner.launches[0]!.tokenFileContent, "cf_tunnel_connector_secret_token_xyz");

    // 5. List linked environments via Relay
    const envList = await fetch(`${daemon.url}/api/cloud-connect/environments`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ deviceAuthFlowId: flow.flowId }),
    }).then((r) => r.json());
    assert.equal(envList.environments.length, 1);
    assert.equal(envList.environments[0].environmentId, capturedEnvironmentId);

    // 6. Inbound Relay /api/t3-connect/health callback + anti-replay
    const nowSec = Math.floor(Date.now() / 1000);
    const healthProof = signRelayEdDsaJwt({
      privateKeyPem: relayMintKeys.privateKeyPem,
      typ: RELAY_HEALTH_REQUEST_TYP,
      payload: {
        iss: mockBaseUrl,
        aud: `t3-env:${capturedEnvironmentId}`,
        sub: "user_clerk_001",
        jti: crypto.randomUUID(),
        iat: nowSec,
        exp: nowSec + 120,
        environmentId: capturedEnvironmentId,
        nonce: "health-nonce-1",
        scope: ["environment:status"],
      },
    });
    const cbHealthRes = await fetch(`${daemon.url}/api/t3-connect/health`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ proof: healthProof }),
    });
    assert.equal(cbHealthRes.status, 200);
    const cbHealth = await cbHealthRes.json();
    assert.equal(cbHealth.status, "online");
    const verifiedHealthResp = verifyRelayEdDsaJwt({
      token: cbHealth.proof,
      publicKeyPem: capturedLinkProofEnvPubKey,
      expectedTyp: RELAY_HEALTH_RESPONSE_TYP,
      expectedIssuer: `t3-env:${capturedEnvironmentId}`,
      expectedAudience: mockBaseUrl,
    });
    assert.equal(verifiedHealthResp.requestNonce, "health-nonce-1");

    // Replay of same health proof MUST fail with 401
    const replayHealthRes = await fetch(`${daemon.url}/api/t3-connect/health`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ proof: healthProof }),
    });
    assert.equal(replayHealthRes.status, 401);

    // 7. Inbound Relay /api/t3-connect/mint-credential -> single-use slnc_* -> Secure Cookie login on tunnel origin!
    const mintProof = signRelayEdDsaJwt({
      privateKeyPem: relayMintKeys.privateKeyPem,
      typ: RELAY_MINT_REQUEST_TYP,
      payload: {
        iss: mockBaseUrl,
        aud: `t3-env:${capturedEnvironmentId}`,
        sub: "user_clerk_001",
        jti: crypto.randomUUID(),
        iat: nowSec,
        exp: nowSec + 120,
        environmentId: capturedEnvironmentId,
        clientProofKeyThumbprint: "jkt_client_abc",
        cnf: { jkt: "jkt_client_abc" },
        nonce: "mint-nonce-1",
        scope: ["environment:connect"],
      },
    });
    const cbMintRes = await fetch(`${daemon.url}/api/t3-connect/mint-credential`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ proof: mintProof }),
    });
    assert.equal(cbMintRes.status, 200);
    const cbMint = await cbMintRes.json();
    assert.match(cbMint.credential, /^slnc_[0-9a-f]{64}$/);
    const verifiedMintResp = verifyRelayEdDsaJwt({
      token: cbMint.proof,
      publicKeyPem: capturedLinkProofEnvPubKey,
      expectedTyp: RELAY_MINT_RESPONSE_TYP,
      expectedIssuer: `t3-env:${capturedEnvironmentId}`,
      expectedAudience: mockBaseUrl,
    });
    assert.equal(verifiedMintResp.credential, cbMint.credential);

    // Hosted app.silan.io cross-origin preflight & credentialed session exchange MUST succeed strictly when linked
    const hostedOrigin = "https://app.silan.io";
    const allowedPreflight = await fetch(`${daemon.url}/api/auth/session`, {
      method: "OPTIONS",
      headers: {
        "X-Forwarded-Proto": "https",
        "X-Forwarded-Host": "prod-abc123.silan.io",
        Origin: hostedOrigin,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type",
      },
    });
    assert.equal(allowedPreflight.status, 204);
    assert.equal(allowedPreflight.headers.get("access-control-allow-origin"), hostedOrigin);
    assert.equal(allowedPreflight.headers.get("access-control-allow-credentials"), "true");

    const evilPreflight = await fetch(`${daemon.url}/api/auth/session`, {
      method: "OPTIONS",
      headers: {
        "X-Forwarded-Proto": "https",
        "X-Forwarded-Host": "prod-abc123.silan.io",
        Origin: "https://evil.example",
        "Access-Control-Request-Method": "POST",
      },
    });
    assert.equal(evilPreflight.status, 403);
    assert.equal(evilPreflight.headers.get("access-control-allow-origin"), null);

    // Exchange single-use slnc_* credential over the dynamically allowed hosted app.silan.io origin!
    const tunnelHeaders = {
      "Content-Type": "application/json",
      "X-Forwarded-Proto": "https",
      "X-Forwarded-Host": "prod-abc123.silan.io",
      Origin: hostedOrigin,
    };
    const sessionLogin = await fetch(`${daemon.url}/api/auth/session`, {
      method: "POST",
      headers: tunnelHeaders,
      body: JSON.stringify({ token: cbMint.credential }),
    });
    assert.equal(sessionLogin.status, 200);
    assert.equal(sessionLogin.headers.get("access-control-allow-origin"), hostedOrigin);
    assert.equal(sessionLogin.headers.get("access-control-allow-credentials"), "true");
    const setCookie = sessionLogin.headers.get("set-cookie") ?? "";
    assert.match(setCookie, /silan_session=[0-9a-f]{64}/);
    assert.match(setCookie, /Secure/i);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Strict/i);

    // Second use of the same single-use slnc_* credential MUST fail with 401
    const reuseLogin = await fetch(`${daemon.url}/api/auth/session`, {
      method: "POST",
      headers: tunnelHeaders,
      body: JSON.stringify({ token: cbMint.credential }),
    });
    assert.equal(reuseLogin.status, 401);

    // 8. Unlink stops tunnel, removes secret files, revokes dynamic hosted origin CORS, and calls Relay DELETE
    const unlinkRes = await fetch(`${daemon.url}/api/cloud-connect/link`, {
      method: "DELETE",
      headers: authHeaders,
      body: JSON.stringify({ deviceAuthFlowId: flow.flowId }),
    });
    assert.equal(unlinkRes.status, 200);
    const unlinkedStatus = await unlinkRes.json();
    assert.equal(unlinkedStatus.linked, false);
    assert.equal(unlinkedStatus.tunnelStatus, "stopped");
    assert.equal(unlinkedOnRelay, true);
    assert.equal(fs.existsSync(path.join(dataDir, "secrets", "cloud-connect", "tunnel.token")), false);
    assert.equal(fs.existsSync(path.join(dataDir, "secrets", "cloud-connect", "env.credential")), false);

    const revokedPreflight = await fetch(`${daemon.url}/api/auth/session`, {
      method: "OPTIONS",
      headers: {
        "X-Forwarded-Proto": "https",
        "X-Forwarded-Host": "prod-abc123.silan.io",
        Origin: hostedOrigin,
        "Access-Control-Request-Method": "POST",
      },
    });
    assert.equal(revokedPreflight.status, 403);
    assert.equal(revokedPreflight.headers.get("access-control-allow-origin"), null);
  } finally {
    await daemon.close();
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
