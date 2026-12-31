import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CloudConnectCard } from "../src/views/CloudConnectCard.tsx";
import { WelcomeView } from "../src/views/WelcomeView.tsx";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("WelcomeView + CloudConnectCard (v0.6 Silan Connect login upgrade)", () => {
  it("renders Silan Connect secondary entry when available and toggles cloud credential input", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/auth/methods")) {
        return jsonResponse({
          localToken: true,
          cloudConnect: {
            available: true,
            linked: true,
            cloudAppUrl: "https://app.silan.io",
            relayUrl: "https://relay.silan.io",
          },
        });
      }
      return jsonResponse({ error: "Unexpected" }, 404);
    });

    const onSignedIn = vi.fn();
    render(<WelcomeView onSignedIn={onSignedIn} />);

    const cloudLink = await screen.findByText("通过 Silan Connect 账号登录");
    expect(cloudLink.closest("a")?.getAttribute("href")).toBe("https://app.silan.io");

    fireEvent.click(screen.getByText("使用云端连接凭据"));
    expect(screen.getByText("云端一次性连接凭据")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalled();
  });

  it("auto-consumes #cloudCredential=slnc_* from URL hash and scrubs browser history", async () => {
    window.history.replaceState(null, "", "/#cloudCredential=slnc_0123456789abcdef");

    const loginBodies: unknown[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/auth/methods")) {
        return jsonResponse({
          localToken: true,
          cloudConnect: {
            available: true,
            linked: true,
            cloudAppUrl: "https://app.silan.io",
            relayUrl: "https://relay.silan.io",
          },
        });
      }
      if (url.endsWith("/api/auth/session") && init?.method === "POST") {
        loginBodies.push(JSON.parse(String(init.body)));
        return jsonResponse({ authenticated: true, principal: "cloud-connect:user_1", isHuman: true, spaceId: null });
      }
      return jsonResponse({ error: "Unexpected" }, 404);
    });

    const onSignedIn = vi.fn();
    render(<WelcomeView onSignedIn={onSignedIn} />);

    await waitFor(() => {
      expect(onSignedIn).toHaveBeenCalledTimes(1);
    });
    expect(loginBodies).toEqual([{ token: "slnc_0123456789abcdef" }]);
    expect(window.location.hash).toBe("");
  });

  it("probes relay/clerk connectivity and links in CloudConnectCard", async () => {
    const onToast = vi.fn();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/cloud-connect/status")) {
        return jsonResponse({
          linked: false,
          relayUrl: "https://relay.silan.io",
          clerkIssuer: "https://clerk.silan.io",
          clerkClientIdConfigured: false,
          environmentId: "env_test01",
          environmentLabel: "Silan Host",
          environmentPublicKeyPem: "-----BEGIN PUBLIC KEY-----\nTEST\n-----END PUBLIC KEY-----",
          cloudUserId: null,
          endpoint: null,
          tunnelStatus: "stopped",
          tunnelId: null,
          tunnelName: null,
          tunnelBinaryFound: true,
          lastCheckedAtMs: null,
          lastError: null,
          allowedCloudOrigins: [],
          pendingDeviceAuthFlowId: null,
          hasAuthorizedDeviceToken: false,
        });
      }
      if (url.endsWith("/api/cloud-connect/probe") && init?.method === "POST") {
        return jsonResponse({
          ok: true,
          relayUrl: "https://relay.silan.io",
          relayHealthy: true,
          relayOpenApiReachable: true,
          clerkIssuer: "https://clerk.silan.io",
          clerkOidcReachable: true,
          clerkJwksReachable: true,
          tunnelBinaryFound: true,
          tunnelBinaryPath: "/usr/local/bin/cloudflared",
          latencyMs: 120,
          checkedAtMs: Date.now(),
          errors: [],
        });
      }
      return jsonResponse({ error: "Unexpected" }, 404);
    });

    render(<CloudConnectCard open onToast={onToast} />);
    await screen.findByText("仅本机模式");

    fireEvent.click(screen.getByRole("button", { name: /检测连通性/ }));
    await screen.findByText("Relay 在线");
    expect(screen.getByText("Clerk 在线")).toBeTruthy();
    expect(screen.getByText("cloudflared 已就绪")).toBeTruthy();
    expect(onToast).toHaveBeenCalledWith("云端连通性正常（120ms）");
  });
});
