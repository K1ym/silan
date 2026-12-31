import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { defaultHttpClient, silanApi } from "../src/transport/api.ts";
import {
  isHostedModeSync,
  loadHostedRuntimeConfig,
  sanitizePublicClerkPublishableKey,
} from "../src/transport/hosted-config.ts";
import {
  setHostedClerkAdapterFactory,
  type HostedClerkAdapter,
  type HostedClerkSnapshot,
} from "../src/transport/hosted-clerk.ts";
import {
  createBrowserDpopSigner,
  HostedRelayClient,
} from "../src/transport/hosted-relay.ts";
import { SilanRealtimeClient, type RealtimeWebSocketLike } from "../src/transport/ws-client.ts";
import { useHostedConnection } from "../src/hooks/useHostedConnection.ts";
import { WelcomeView } from "../src/views/WelcomeView.tsx";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function decodeJwtPart(segment: string): Record<string, unknown> {
  const norm = segment.replace(/-/gu, "+").replace(/_/gu, "/");
  const padded = norm.padEnd(Math.ceil(norm.length / 4) * 4, "=");
  return JSON.parse(atob(padded)) as Record<string, unknown>;
}

function createFakeClerkAdapter(initial: HostedClerkSnapshot, token: string | null = "clerk_jwt_test") {
  let snap = initial;
  const listeners = new Set<(next: HostedClerkSnapshot) => void>();
  const openSignIn = vi.fn(async () => {});
  const signOut = vi.fn(async () => {
    snap = { status: "signed_out", user: null, error: null };
    for (const l of listeners) l(snap);
  });

  const adapter: HostedClerkAdapter & { setSnap: (next: HostedClerkSnapshot) => void } = {
    async load() {
      return snap;
    },
    getSnapshot() {
      return snap;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    openSignIn,
    signOut,
    async getRelayToken() {
      return snap.status === "signed_in" ? token : null;
    },
    setSnap(next) {
      snap = next;
      for (const l of listeners) l(snap);
    },
  };
  return { adapter, openSignIn, signOut };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  defaultHttpClient.setBaseUrl(null);
  defaultHttpClient.setToken(null);
  setHostedClerkAdapterFactory(null);
  delete window.__SILAN_RUNTIME_CONFIG__;
  window.sessionStorage?.clear();
  window.history.replaceState(null, "", "/");
});

describe("Hosted mode detection & local-first isolation", () => {
  it("keeps loopback, LAN, and single-device tunnel origins strictly in local-first mode with zero cloud fetches", async () => {
    const fetchSpy = vi.fn();

    for (const hostname of [
      "127.0.0.1",
      "localhost",
      "192.168.1.42",
      "10.0.0.5",
      "studio.local",
      "my-box.tailnet.ts.net",
      "prod-abc123.silan.io",
    ]) {
      expect(isHostedModeSync({ location: { hostname }, env: {}, runtimeMarker: null })).toBe(false);
      const cfg = await loadHostedRuntimeConfig({
        location: { hostname, origin: `https://${hostname}` },
        env: {},
        runtimeMarker: null,
        fetchFn: fetchSpy as unknown as typeof globalThis.fetch,
      });
      expect(cfg.hosted).toBe(false);
      expect(cfg.environment).toBe("local");
    }

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("activates hosted mode on app.silan.io, preview workers, or VITE_SILAN_HOSTED=1 and loads safe /runtime-config.json", async () => {
    expect(isHostedModeSync({ location: { hostname: "app.silan.io" }, env: {}, runtimeMarker: null })).toBe(true);
    expect(
      isHostedModeSync({
        location: { hostname: "silan-app-preview.silan.workers.dev" },
        env: {},
        runtimeMarker: null,
      }),
    ).toBe(true);
    expect(
      isHostedModeSync({
        location: { hostname: "127.0.0.1" },
        env: { VITE_SILAN_HOSTED: "1" },
        runtimeMarker: null,
      }),
    ).toBe(true);

    const validPk = `pk_live_${btoa("clerk.silan.io$")}`;
    const cfg = await loadHostedRuntimeConfig({
      location: { hostname: "app.silan.io", origin: "https://app.silan.io" },
      env: {},
      runtimeMarker: null,
      fetchFn: vi.fn(async () =>
        jsonResponse({
          hosted: true,
          environment: "production",
          relayUrl: "https://relay.silan.io",
          clerkPublishableKey: validPk,
          clerkJwtTemplate: "silan-relay",
        }),
      ) as unknown as typeof globalThis.fetch,
    });
    expect(cfg.hosted).toBe(true);
    expect(cfg.clerkPublishableKey).toBe(validPk);
    expect(cfg.clerkIssuer).toBe("https://clerk.silan.io");
    expect(sanitizePublicClerkPublishableKey("sk_live_not_allowed_123456")).toBeNull();
  });
});

describe("Dynamic API, SSE turn stream, and WebSocket routing", () => {
  it("keeps relative same-origin transport in local mode and routes dynamically to tunnel URLs when bound", async () => {
    expect(defaultHttpClient.getHttpBaseUrl()).toBe("");
    expect(defaultHttpClient.getWsBaseUrl()).toBeNull();
    expect(defaultHttpClient.resolveUrl("/api/spaces")).toBe("/api/spaces");
    expect(defaultHttpClient.credentialsMode()).toBe("same-origin");

    defaultHttpClient.setBaseUrl({
      httpBaseUrl: "https://prod-abc123.silan.io/",
      wsBaseUrl: "wss://prod-abc123.silan.io/",
    });
    expect(defaultHttpClient.getHttpBaseUrl()).toBe("https://prod-abc123.silan.io");
    expect(defaultHttpClient.getWsBaseUrl()).toBe("wss://prod-abc123.silan.io");
    expect(defaultHttpClient.resolveUrl("/api/spaces")).toBe("https://prod-abc123.silan.io/api/spaces");
    expect(defaultHttpClient.credentialsMode()).toBe("include");

    // Insecure non-loopback HTTP endpoint must fail closed
    expect(() => defaultHttpClient.setBaseUrl({ httpBaseUrl: "http://evil.example.com" })).toThrow();

    const calls: Array<{ url: string; credentials?: RequestCredentials }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({ url, credentials: init?.credentials });
      if (url.endsWith("/api/runtime/turn")) {
        return jsonResponse({ conversationId: "conv_1", replyText: "来自远程设备" });
      }
      if (url.endsWith("/api/ws/ticket")) {
        return jsonResponse({ ticket: "ws_tkt_remote", expiresAtMs: Date.now() + 30_000 }, 201);
      }
      return jsonResponse({ ok: true, status: "ready", version: "0.6.0", chainValid: true });
    });

    await silanApi.getHealth();
    const turn = await silanApi.runTurn({ spaceId: "sp_1", prompt: "你好" });
    expect(turn.reply).toBe("来自远程设备");

    expect(calls[0]).toEqual({
      url: "https://prod-abc123.silan.io/api/health",
      credentials: "include",
    });
    expect(calls[1]).toEqual({
      url: "https://prod-abc123.silan.io/api/runtime/turn",
      credentials: "include",
    });

    // WebSocket routes dynamically through wsOriginProvider
    const openedWsUrls: string[] = [];
    const wsClient = new SilanRealtimeClient({
      wsOriginProvider: () => defaultHttpClient.getWsBaseUrl(),
      webSocketFactory: (url) => {
        openedWsUrls.push(url);
        const fake: RealtimeWebSocketLike = {
          readyState: 1,
          onopen: null,
          onmessage: null,
          onclose: null,
          onerror: null,
          send: () => {},
          close: () => {},
        };
        return fake;
      },
    });
    await wsClient.connect();
    wsClient.disconnect();
    expect(openedWsUrls).toEqual([
      "wss://prod-abc123.silan.io/ws?ticket=ws_tkt_remote&afterCursor=0",
    ]);
  });
});

describe("HostedRelayClient (RFC 9449 DPoP + relay.silan.io protocol)", () => {
  it("lists environments, exchanges DPoP token, probes status, and mints single-use connect credential", async () => {
    const signer = createBrowserDpopSigner({ persistInIndexedDb: false });
    const expectedThumbprint = await signer.getThumbprint();
    expect(expectedThumbprint.length).toBeGreaterThan(20);

    let tokenExchangeCalls = 0;
    const seenAuthHeaders: string[] = [];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const headers = new Headers(init?.headers);
      seenAuthHeaders.push(`${init?.method ?? "GET"} ${new URL(url).pathname} :: ${headers.get("authorization") ?? "none"}`);

      if (url === "https://relay.silan.io/v1/environments") {
        expect(headers.get("authorization")).toBe("Bearer clerk_jwt_valid");
        return jsonResponse({
          environments: [
            {
              environmentId: "env_mac01",
              label: "Mac Studio",
              endpoint: {
                httpBaseUrl: "https://prod-mac01.silan.io",
                wsBaseUrl: "wss://prod-mac01.silan.io",
                providerKind: "cloudflare_tunnel",
              },
              linkedAt: "2026-12-30T10:00:00.000Z",
            },
          ],
        });
      }

      if (url === "https://relay.silan.io/v1/client/dpop-token") {
        tokenExchangeCalls += 1;
        const dpop = headers.get("dpop") ?? "";
        const [hdrSeg, paySeg] = dpop.split(".");
        const hdr = decodeJwtPart(hdrSeg!);
        const pay = decodeJwtPart(paySeg!);
        expect(hdr.typ).toBe("dpop+jwt");
        expect(hdr.alg).toBe("ES256");
        expect(pay.htm).toBe("POST");
        expect(pay.htu).toBe("https://relay.silan.io/v1/client/dpop-token");
        const bodyParams = new URLSearchParams(String(init?.body ?? ""));
        expect(bodyParams.get("client_id")).toBe("t3-web");
        expect(bodyParams.get("subject_token")).toBe("clerk_jwt_valid");
        expect(bodyParams.get("resource")).toBe("https://relay.silan.io");
        return jsonResponse({
          access_token: `dpop_tok_${tokenExchangeCalls}`,
          issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
          token_type: "DPoP",
          expires_in: 300,
          scope: "environment:status environment:connect",
        });
      }

      if (url === "https://relay.silan.io/v1/environments/env_mac01/status") {
        expect(headers.get("authorization")).toBe("DPoP dpop_tok_1");
        const dpop = headers.get("dpop") ?? "";
        const pay = decodeJwtPart(dpop.split(".")[1]!);
        expect(typeof pay.ath).toBe("string");
        return jsonResponse({
          environmentId: "env_mac01",
          endpoint: {
            httpBaseUrl: "https://prod-mac01.silan.io",
            wsBaseUrl: "wss://prod-mac01.silan.io",
            providerKind: "cloudflare_tunnel",
          },
          status: "online",
          checkedAt: "2026-12-31T02:20:00.000Z",
          descriptor: { serverVersion: "0.6.0", platform: { os: "darwin", arch: "arm64" } },
        });
      }

      if (url === "https://relay.silan.io/v1/environments/env_mac01/connect") {
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        expect(body.clientProofKeyThumbprint).toBe(expectedThumbprint);
        return jsonResponse({
          environmentId: "env_mac01",
          endpoint: {
            httpBaseUrl: "https://prod-mac01.silan.io",
            wsBaseUrl: "wss://prod-mac01.silan.io",
            providerKind: "cloudflare_tunnel",
          },
          credential: "slnc_fedcba9876543210",
          expiresAt: "2026-12-31T02:35:00.000Z",
        });
      }

      return jsonResponse({ error: "NotFound" }, 404);
    });

    const client = new HostedRelayClient({
      relayUrl: "https://relay.silan.io",
      fetchFn: fetchMock as unknown as typeof globalThis.fetch,
      dpopSigner: signer,
    });

    const envs = await client.listEnvironments("clerk_jwt_valid");
    expect(envs).toHaveLength(1);
    expect(envs[0]!.label).toBe("Mac Studio");

    const status = await client.getEnvironmentStatus("clerk_jwt_valid", "env_mac01");
    expect(status.status).toBe("online");
    expect(status.serverVersion).toBe("0.6.0");

    const conn = await client.connectEnvironment("clerk_jwt_valid", "env_mac01");
    expect(conn.credential).toBe("slnc_fedcba9876543210");
    expect(conn.endpoint.wsBaseUrl).toBe("wss://prod-mac01.silan.io");
    // Reused cached DPoP access token across status + connect
    expect(tokenExchangeCalls).toBe(1);
    expect(seenAuthHeaders.length).toBe(4);
  });
});

describe("WelcomeView + HostedConnectPanel end-to-end hosted flow", () => {
  it("renders Clerk sign-in CTA when signed out and handles unconfigured publishable key gracefully", async () => {
    window.__SILAN_RUNTIME_CONFIG__ = {
      hosted: true,
      environment: "preview",
      relayUrl: "https://relay.silan.io",
      clerkPublishableKey: null,
    };

    const { adapter, openSignIn } = createFakeClerkAdapter({
      status: "signed_out",
      user: null,
      error: null,
    });
    setHostedClerkAdapterFactory(() => adapter);

    function Harness() {
      const hosted = useHostedConnection();
      return <WelcomeView onSignedIn={vi.fn()} hosted={hosted} />;
    }

    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status: 404 }));
    render(<Harness />);

    const signInBtn = await screen.findByRole("button", { name: /登录 Silan 账号/ });
    fireEvent.click(signInBtn);
    expect(openSignIn).toHaveBeenCalledTimes(1);

    // Unconfigured state shows honest fallback without crashing
    act(() => {
      adapter.setSnap({ status: "unconfigured", user: null, error: null });
    });
    expect(await screen.findByText(/当前托管环境尚未配置账号登录密钥/)).toBeTruthy();
  });

  it("lists online/offline devices, connects to selected device via Tunnel URL, and cleanly switches device or signs out", async () => {
    window.__SILAN_RUNTIME_CONFIG__ = {
      hosted: true,
      environment: "production",
      relayUrl: "https://relay.silan.io",
      clerkPublishableKey: `pk_live_${btoa("clerk.silan.io$")}`,
    };

    const { adapter, signOut } = createFakeClerkAdapter(
      {
        status: "signed_in",
        user: { id: "user_1", displayName: "Lev", email: "lev@silan.io" },
        error: null,
      },
      "clerk_jwt_signed_in",
    );
    setHostedClerkAdapterFactory(() => adapter);

    const loginCalls: Array<{ url: string; token: string }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "/runtime-config.json") {
        return jsonResponse({
          hosted: true,
          environment: "production",
          relayUrl: "https://relay.silan.io",
          clerkPublishableKey: `pk_live_${btoa("clerk.silan.io$")}`,
        });
      }
      if (url === "https://relay.silan.io/v1/environments") {
        return jsonResponse({
          environments: [
            {
              environmentId: "env_online",
              label: "工作室 Mac",
              endpoint: {
                httpBaseUrl: "https://studio-01.silan.io",
                wsBaseUrl: "wss://studio-01.silan.io",
                providerKind: "cloudflare_tunnel",
              },
              linkedAt: "2026-12-30T08:00:00.000Z",
            },
            {
              environmentId: "env_offline",
              label: "书房主机",
              endpoint: {
                httpBaseUrl: "https://study-02.silan.io",
                wsBaseUrl: "wss://study-02.silan.io",
                providerKind: "cloudflare_tunnel",
              },
              linkedAt: "2026-12-29T08:00:00.000Z",
            },
          ],
        });
      }
      if (url === "https://relay.silan.io/v1/client/dpop-token") {
        return jsonResponse({
          access_token: "dpop_tok_live",
          issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
          token_type: "DPoP",
          expires_in: 300,
          scope: "environment:status environment:connect",
        });
      }
      if (url === "https://relay.silan.io/v1/environments/env_online/status") {
        return jsonResponse({
          environmentId: "env_online",
          endpoint: {
            httpBaseUrl: "https://studio-01.silan.io",
            wsBaseUrl: "wss://studio-01.silan.io",
            providerKind: "cloudflare_tunnel",
          },
          status: "online",
          checkedAt: new Date().toISOString(),
        });
      }
      if (url === "https://relay.silan.io/v1/environments/env_offline/status") {
        return jsonResponse({
          environmentId: "env_offline",
          endpoint: {
            httpBaseUrl: "https://study-02.silan.io",
            wsBaseUrl: "wss://study-02.silan.io",
            providerKind: "cloudflare_tunnel",
          },
          status: "offline",
          offlineReason: "tunnel_released",
          checkedAt: new Date().toISOString(),
        });
      }
      if (url === "https://relay.silan.io/v1/environments/env_online/connect") {
        return jsonResponse({
          environmentId: "env_online",
          endpoint: {
            httpBaseUrl: "https://studio-01.silan.io",
            wsBaseUrl: "wss://studio-01.silan.io",
            providerKind: "cloudflare_tunnel",
          },
          credential: "slnc_online_cred_01",
          expiresAt: new Date(Date.now() + 300_000).toISOString(),
        });
      }
      if (url === "https://studio-01.silan.io/api/auth/session" && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { token: string };
        loginCalls.push({ url, token: body.token });
        return jsonResponse({ authenticated: true, principal: "cloud-connect:user_1", isHuman: true, spaceId: null });
      }
      if (url === "https://studio-01.silan.io/api/auth/session" && init?.method === "DELETE") {
        return jsonResponse({ authenticated: false });
      }
      return jsonResponse({ error: "NotFound" }, 404);
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(fetchMock as unknown as typeof globalThis.fetch);

    const onConnected = vi.fn();
    const onDisconnected = vi.fn();
    const relayClient = new HostedRelayClient({
      relayUrl: "https://relay.silan.io",
      fetchFn: fetchMock as unknown as typeof globalThis.fetch,
      dpopSigner: createBrowserDpopSigner({ persistInIndexedDb: false }),
    });

    let latestHosted!: ReturnType<typeof useHostedConnection>;
    function LiveHarness() {
      const hosted = useHostedConnection({
        onConnected,
        onDisconnected,
        relayClientFactory: () => relayClient,
      });
      latestHosted = hosted;
      return <WelcomeView onSignedIn={vi.fn()} hosted={hosted} />;
    }

    render(<LiveHarness />);
    expect(await screen.findByText("工作室 Mac")).toBeTruthy();
    expect(await screen.findByText("书房主机")).toBeTruthy();
    expect(await screen.findByText("远程隧道未开启")).toBeTruthy();
    expect(screen.getByText("在线")).toBeTruthy();

    const onlineRow = screen.getByTestId("hosted-device-row-env_online");
    const connectBtn = onlineRow.querySelector("button");
    expect(connectBtn).toBeTruthy();
    fireEvent.click(connectBtn!);

    await waitFor(() => {
      expect(onConnected).toHaveBeenCalledTimes(1);
    });
    expect(loginCalls).toEqual([
      { url: "https://studio-01.silan.io/api/auth/session", token: "slnc_online_cred_01" },
    ]);
    expect(defaultHttpClient.getHttpBaseUrl()).toBe("https://studio-01.silan.io");
    expect(defaultHttpClient.getWsBaseUrl()).toBe("wss://studio-01.silan.io");

    // Switch device resets base URL without signing out Clerk
    act(() => {
      latestHosted.switchDevice();
    });
    expect(defaultHttpClient.getHttpBaseUrl()).toBe("");
    expect(defaultHttpClient.getWsBaseUrl()).toBeNull();
    expect(signOut).not.toHaveBeenCalled();

    // Sign out signs out Clerk cleanly
    await act(async () => {
      await latestHosted.signOutCloud();
    });
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(onDisconnected).toHaveBeenCalled();
  });

  it("offers direct tunnel URL recovery and resets base URL if cross-origin session login is blocked", async () => {
    window.__SILAN_RUNTIME_CONFIG__ = {
      hosted: true,
      environment: "production",
      relayUrl: "https://relay.silan.io",
      clerkPublishableKey: `pk_live_${btoa("clerk.silan.io$")}`,
    };

    const { adapter } = createFakeClerkAdapter(
      {
        status: "signed_in",
        user: { id: "user_1", displayName: "Lev", email: "lev@silan.io" },
        error: null,
      },
      "clerk_jwt_signed_in",
    );
    setHostedClerkAdapterFactory(() => adapter);

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "/runtime-config.json") {
        return jsonResponse({ hosted: true, environment: "production", relayUrl: "https://relay.silan.io" });
      }
      if (url === "https://relay.silan.io/v1/environments") {
        return jsonResponse({
          environments: [
            {
              environmentId: "env_cors",
              label: "客厅 Mac",
              endpoint: {
                httpBaseUrl: "https://living-01.silan.io",
                wsBaseUrl: "wss://living-01.silan.io",
                providerKind: "cloudflare_tunnel",
              },
              linkedAt: "2026-12-30T08:00:00.000Z",
            },
          ],
        });
      }
      if (url === "https://relay.silan.io/v1/client/dpop-token") {
        return jsonResponse({
          access_token: "dpop_tok_cors",
          issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
          token_type: "DPoP",
          expires_in: 300,
          scope: "environment:status environment:connect",
        });
      }
      if (url === "https://relay.silan.io/v1/environments/env_cors/status") {
        return jsonResponse({
          environmentId: "env_cors",
          endpoint: {
            httpBaseUrl: "https://living-01.silan.io",
            wsBaseUrl: "wss://living-01.silan.io",
            providerKind: "cloudflare_tunnel",
          },
          status: "online",
          checkedAt: new Date().toISOString(),
        });
      }
      if (url === "https://relay.silan.io/v1/environments/env_cors/connect") {
        return jsonResponse({
          environmentId: "env_cors",
          endpoint: {
            httpBaseUrl: "https://living-01.silan.io",
            wsBaseUrl: "wss://living-01.silan.io",
            providerKind: "cloudflare_tunnel",
          },
          credential: "slnc_cors_handoff_99",
          expiresAt: new Date(Date.now() + 300_000).toISOString(),
        });
      }
      if (url === "https://living-01.silan.io/api/auth/session") {
        throw new TypeError("Failed to fetch");
      }
      return jsonResponse({ error: "NotFound" }, 404);
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(fetchMock as unknown as typeof globalThis.fetch);

    const relayClient = new HostedRelayClient({
      relayUrl: "https://relay.silan.io",
      fetchFn: fetchMock as unknown as typeof globalThis.fetch,
      dpopSigner: createBrowserDpopSigner({ persistInIndexedDb: false }),
    });

    function CorsHarness() {
      const hosted = useHostedConnection({ relayClientFactory: () => relayClient });
      return <WelcomeView onSignedIn={vi.fn()} hosted={hosted} />;
    }

    render(<CorsHarness />);
    expect(await screen.findByText("客厅 Mac")).toBeTruthy();

    const row = screen.getByTestId("hosted-device-row-env_cors");
    fireEvent.click(row.querySelector("button")!);

    const directLink = await screen.findByText("在设备专属地址直接打开");
    expect(directLink.closest("a")?.getAttribute("href")).toBe(
      "https://living-01.silan.io/#cloudCredential=slnc_cors_handoff_99",
    );
    expect(defaultHttpClient.getHttpBaseUrl()).toBe("");
  });
});
